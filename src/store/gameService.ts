import type { LeaderboardScope } from './leaderboard.js';
import { BOT_NAMES, BOT_PIECES, botId } from '../engine/data/botNames.js';
import { decide, type Move } from '../../bot/src/decide.js';
import type { TradeAssets as BotAssets } from '../../bot/src/types.js';
import { randomUUID } from 'node:crypto';
import {
  EngineError,
  actionTargets,
  addPlayer,
  abortGame,
  applyAction,
  restartGame,
  auctionTurnDue,
  availableActions,
  clearMissedTurns,
  clockSeconds,
  countdownDue,
  createGame,
  expireTrades,
  recordTimeout,
  resetsClock,
  showsLife,
  startGame,
  systemRandom,
  timeoutAction,
  tradesDue,
  turnClockDue,
  updateCountdown,
  waitingOn,
  type Action,
  type ActionType,
  type TradeAssets,
  type DeckName,
  type GameEvent,
  type GameOptions,
  type GamePhase,
  type ActionResult,
  type GameState,
  type RandomSource,
} from '../engine/index.js';
import type { AuthenticatedPlayer, EventRecord, GameRepository, RegisteredPlayer } from './gameRepository.js';
import type { GameMode } from './gameRepository.js';
/** Every phase a game can be in, for listing games by phase. */
const ALL_PHASES: GamePhase[] = ['lobby', 'awaiting_roll', 'awaiting_buy_decision', 'auction', 'resolving_debt', 'awaiting_end_turn', 'finished'];
import { SWEEP_INTERVAL_MS, type RetentionPolicy, type SweepResult } from './retention.js';

/** How long a leave confirmation code stays valid. */
export const LEAVE_CONFIRMATION_SECONDS = 60;

/** The "are you sure?" answer to a first request to leave. Nothing has changed yet. */
export interface LeaveConfirmation {
  confirmationRequired: true;
  confirmationCode: string;
  expiresInSeconds: number;
  message: string;
  inLobby: boolean;
  /** What the player gives up (all zero in a lobby). */
  forfeits: { cash: number; properties: number[]; buildings: number; getOutOfJailCards: number };
  /** The player who receives it all (a creditor owed money), or null for the bank. */
  assetsGoTo: string | null;
  confirmWith: string;
}

/** Runs `fn` after `ms` and returns a function that cancels it. Injected so tests control time. */
export type Scheduler = (fn: () => void, ms: number) => () => void;
const timerScheduler: Scheduler = (fn, ms) => {
  const t = setTimeout(fn, ms);
  t.unref(); // a pending countdown must not keep the process alive
  return () => clearTimeout(t);
};

/** An open room, as listed to players looking for a game. */
export interface RoomSummary {
  id: string;
  players: { id: string; name: string }[];
  playerCount: number;
  minPlayers: number;
  maxPlayers: number;
  /** When the game starts unless someone else joins first (epoch milliseconds), or null while waiting for a second player. */
  startsAt: number | null;
  secondsUntilStart: number | null;
  status: 'waiting_for_players' | 'starting';
  /** A practice room against bots. It is listed like any other, but quick-join never puts a stranger in it. */
  sandbox: boolean;
}

/** A game being played, as listed to people who want to watch it. */
export interface GameSummary {
  id: string;
  phase: GamePhase;
  /** Whose turn it is. */
  currentPlayerId: string;
  /** How many events the game has produced so far: a rough measure of how far along it is. */
  eventSeq: number;
  /** A practice game against bots rather than a real (tournament) game. */
  sandbox: boolean;
  players: { id: string; name: string; token: string; cash: number; bankrupt: boolean; left: boolean }[];
}

/** What clients see of a game. The order of the card decks is hidden; only their sizes are shown. */
export type PublicGameState = Omit<GameState, 'decks'> & {
  decks: Record<DeckName, { cardsInDrawPile: number; jailCardHolder: string | null }>;
};

export interface GameView {
  state: PublicGameState;
  availableActions: Record<string, ActionType[]>;
  /** Per player: for each property-management action available, the space indices it applies to. */
  actionTargets: Record<string, Record<string, number[]>>;
}

/** Orchestrates engine + storage. Actions are serialised per game. */
export class GameService {
  private locks = new Map<string, Promise<unknown>>();

  constructor(
    private repo: GameRepository,
    private random: RandomSource = systemRandom,
    private now: () => number = Date.now,
    private schedule: Scheduler = timerScheduler,
    /** What to delete and when. null = keep everything (tests, throwaway servers). */
    private retention: RetentionPolicy | null = null,
    private onSweep: (result: SweepResult) => void = () => undefined,
    /** A token stops working this long after it was last used (ms). 0 = never. */
    private tokenTtlMs = 0,
    /** Which games may be started until the organiser chooses. null = both (tests, trusted setups). */
    private initialMode: GameMode | null = null,
  ) {}

  async gameMode(): Promise<GameMode | null> {
    return (await this.repo.gameMode()) ?? this.initialMode;
  }

  /** Refuses a new room or a new seat in a game of the kind that is not being played at the moment. */
  private async requireAllowed(sandbox: boolean): Promise<void> {
    const mode = await this.gameMode();
    if (mode === 'sandbox' && !sandbox) {
      throw new EngineError('SANDBOX_ONLY', 'Only sandbox games are allowed for now: create a room with "sandbox": true and join it by id');
    }
    if (mode === 'tournament' && sandbox) {
      throw new EngineError('TOURNAMENT_ONLY', 'Only tournament games are allowed for now: leave "sandbox" out of the request');
    }
  }

  private cancelSweep: (() => void) | null = null;

  /** One pending timer per game: a room's start, an auction bidder's deadline, or the player the game is waiting on. */
  private timers = new Map<string, () => void>();

  /** Live listeners for new events, by game (long-polling and streaming clients). */
  private listeners = new Map<string, Set<(records: EventRecord[]) => void>>();

  /** Leave confirmations waiting to be confirmed, by `gameId:playerId`. Deliberately not persisted: after a restart, just ask again. */
  private pendingLeaves = new Map<string, { code: string; expiresAt: number }>();

  private async withLock<T>(gameId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(gameId) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    this.locks.set(gameId, run.catch(() => undefined));
    return run;
  }

  /** Games with a bot move already scheduled, so a burst of changes schedules only one. */
  private botTimers = new Map<string, () => void>();
  /** Refused bot moves in a row, per game: a bot that keeps picking something illegal is left alone rather than spun on. */
  private botFailures = new Map<string, number>();

  private async load(id: string): Promise<GameState> {
    const state = await this.repo.get(id);
    if (!state) throw new EngineError('GAME_NOT_FOUND', `Game ${id} not found`);
    return state;
  }

  view(state: GameState): GameView {
    const { decks, ...rest } = state;
    const publicDecks = Object.fromEntries(
      Object.entries(decks).map(([name, d]) => [name, { cardsInDrawPile: d.drawPile.length, jailCardHolder: d.jailCardHolder }]),
    ) as PublicGameState['decks'];
    return {
      state: { ...rest, decks: publicDecks },
      availableActions: Object.fromEntries(state.players.map((p) => [p.id, availableActions(state, p.id)])),
      actionTargets: Object.fromEntries(state.players.map((p) => [p.id, actionTargets(state, p.id)])),
    };
  }

  async create(options: Partial<GameOptions>): Promise<GameView> {
    const state = createGame(options);
    await this.requireAllowed(state.options.sandbox);
    await this.repo.save(state);
    return this.view(state);
  }

  async get(id: string): Promise<GameView> {
    return this.view(await this.loadFresh(id));
  }

  // ---- The clock: room countdowns and auction turn deadlines ----

  /**
   * Records a change: stamps a new auction bidder's deadline, numbers the events, saves the game and
   * its events together, re-arms the timer and tells live listeners. Every state change goes through
   * here, so the event feed can never miss one. Returns the saved state and every event (including
   * the ones added here).
   */
  private async commit(
    state: GameState,
    events: GameEvent[],
    joiningPlayerId?: string,
    actor?: { playerId: string; type: Action['type'] },
  ): Promise<{ state: GameState; events: GameEvent[] }> {
    const stamped = this.stampTrades(this.stampTurnClock(this.stampAuction(state), actor));
    // A new proposal's event is built by the engine before it has an expiry: show it the stamped trade.
    const all = [...events, ...stamped.events].map((e): GameEvent => (e.type === 'trade_proposed' ? { ...e, trade: stamped.state.trades.find((t) => t.id === e.trade.id) ?? e.trade } : e));
    const at = this.now();
    const records: EventRecord[] = all.map((event, i) => ({ seq: state.eventSeq + 1 + i, at, event }));
    const next: GameState = { ...stamped.state, eventSeq: state.eventSeq + all.length };
    await this.repo.save(next, joiningPlayerId, records);
    this.arm(next);
    this.publish(next.id, records);
    if (next.options.sandbox) this.scheduleBots(next);
    return { state: next, events: all };
  }

  /** When a new bidder's turn begins (the engine leaves the deadline empty), gives them their time limit. */
  private stampAuction(state: GameState): { state: GameState; events: GameEvent[] } {
    const a = state.auction;
    const seconds = state.options.auctionTurnSeconds;
    if (!a || a.turnEndsAt !== null || seconds <= 0) return { state, events: [] };
    const turnEndsAt = this.now() + seconds * 1000;
    return {
      state: { ...state, auction: { ...a, turnEndsAt } },
      events: [{ type: 'auction_turn_started', playerId: a.currentBidderId, turnEndsAt }],
    };
  }

  /** Gives each new trade proposal its expiry. */
  private stampTrades(stamped: { state: GameState; events: GameEvent[] }): { state: GameState; events: GameEvent[] } {
    const { state } = stamped;
    const seconds = state.options.tradeSeconds;
    if (!(seconds > 0) || !state.trades.some((t) => t.expiresAt == null)) return stamped;
    const expiresAt = this.now() + seconds * 1000;
    const trades = state.trades.map((t) => (t.expiresAt == null ? { ...t, expiresAt } : t));
    return { state: { ...state, trades }, events: stamped.events };
  }

  /**
   * Keeps the clock on whoever the game is waiting on. A running clock is kept while the same player
   * is still being waited on in the same phase, so other players' trades and management don't reset it,
   * and neither do the waited-on player's own non-progress actions (see resetsClock). Anything else
   * starts a fresh full window, including an expired clock that has just been acted on.
   */
  private stampTurnClock(
    stamped: { state: GameState; events: GameEvent[] },
    actor?: { playerId: string; type: Action['type'] },
  ): { state: GameState; events: GameEvent[] } {
    const { state } = stamped;
    const wait = waitingOn(state);
    const seconds = wait ? clockSeconds(state, wait.phase) : 0;
    if (!wait || seconds === 0) return { state: state.turnClock ? { ...state, turnClock: null } : state, events: stamped.events };
    const old = state.turnClock;
    const progressed = !!actor && actor.playerId === wait.playerId && resetsClock(wait.phase, actor.type);
    if (old && old.playerId === wait.playerId && old.phase === wait.phase && old.endsAt > this.now() && !progressed) return stamped;
    const endsAt = this.now() + seconds * 1000;
    return {
      state: { ...state, turnClock: { playerId: wait.playerId, phase: wait.phase, endsAt } },
      events: [...stamped.events, { type: 'turn_timer_started', playerId: wait.playerId, phase: wait.phase, endsAt }],
    };
  }

  /** Whatever has come due: a room's start, an auction bidder or a player who ran out of time. */
  /** Lapsed trade proposals are withdrawn first, then whatever else came due is applied on top. */
  private applyDue(game: GameState): ActionResult | null {
    const lapsed = expireTrades(game, this.now());
    const rest = this.applyDueTimers(lapsed.state);
    if (lapsed.events.length === 0) return rest;
    return { state: rest?.state ?? lapsed.state, events: [...lapsed.events, ...(rest?.events ?? [])] };
  }

  private applyDueTimers(game: GameState): ActionResult | null {
    const now = this.now();
    if (countdownDue(game, now)) return startGame(game, this.random);
    if (auctionTurnDue(game, now)) {
      const bidder = game.auction!.currentBidderId;
      const passed = applyAction(game, bidder, { type: 'auction_pass' }, this.random);
      const counted = recordTimeout(passed, bidder);
      return { state: counted.state, events: [{ type: 'auction_turn_timed_out', playerId: bidder }, ...counted.events] };
    }
    if (turnClockDue(game, now)) {
      const clock = game.turnClock!;
      const action = timeoutAction(clock.phase);
      const waiting = waitingOn(game);
      if (!action || !waiting || waiting.playerId !== clock.playerId || waiting.phase !== clock.phase) return null;
      const result = applyAction(game, clock.playerId, action, this.random);
      const counted = recordTimeout(result, clock.playerId);
      return { state: counted.state, events: [{ type: 'turn_timed_out', playerId: clock.playerId, action: action.type }, ...counted.events] };
    }
    return null;
  }

  /**
   * Loads a game, first applying anything that has come due. A timer normally does this on time;
   * checking on every read means a missed timer (a restart, a slow event loop) can only ever make
   * it late by one request, never lose it.
   */
  private async loadFresh(id: string): Promise<GameState> {
    const game = await this.load(id);
    if (!this.applyDueNow(game)) return game;
    await this.tick(id);
    return this.load(id);
  }

  private applyDueNow(game: GameState): boolean {
    return countdownDue(game, this.now()) || auctionTurnDue(game, this.now()) || turnClockDue(game, this.now()) || tradesDue(game, this.now());
  }

  /** Applies what is due, exactly once (the check and the change happen under the game's lock). */
  private async tick(gameId: string): Promise<void> {
    await this.withLock(gameId, async () => {
      const game = await this.repo.get(gameId);
      if (!game) return;
      const due = this.applyDue(game);
      if (due) await this.commit(due.state, due.events);
      else this.arm(game); // the deadline moved (a newcomer, or a bid) since this timer was set
    });
  }

  private disarm(gameId: string) {
    this.timers.get(gameId)?.();
    this.timers.delete(gameId);
  }

  /** Sets (or clears) the timer to match the game's next deadline. */
  private arm(game: GameState) {
    this.disarm(game.id);
    const phaseDeadline = game.phase === 'lobby' ? game.startsAt : game.phase === 'auction' ? (game.auction?.turnEndsAt ?? null) : (game.turnClock?.endsAt ?? null);
    // Trade proposals each lapse on their own; the timer is for whichever deadline comes first.
    const expiries = game.phase === 'finished' ? [] : game.trades.flatMap((t) => (t.expiresAt == null ? [] : [t.expiresAt]));
    const all = [...(phaseDeadline === null ? [] : [phaseDeadline]), ...expiries];
    if (all.length === 0) return;
    const deadline = Math.min(...all);
    const id = game.id;
    this.timers.set(id, this.schedule(() => void this.tick(id).catch(() => undefined), Math.max(0, deadline - this.now())));
  }

  /** Re-arms every waiting room, running auction and turn clock. Call once at startup, so a restart cannot strand one. */
  /**
   * Deletes old games and events by the retention policy, then drops the timers of any game that
   * went (an idle game's timers are normally long gone, but a deleted one must not fire).
   */
  async sweep(): Promise<SweepResult> {
    const result = await this.repo.sweep(this.retention!, this.now());
    for (const id of [...result.finished, ...result.lobbies, ...result.idle]) {
      this.disarm(id);
      this.listeners.delete(id);
    }
    if (result.eventsPruned + result.finished.length + result.lobbies.length + result.idle.length + result.players.length > 0) this.onSweep(result);
    return result;
  }

  /** Sweeps now and then every hour. A failed sweep is tried again next time, never fatal. */
  private startSweeping() {
    if (!this.retention) return;
    const run = async () => {
      try {
        await this.sweep();
      } catch {
        // the next sweep tries again
      }
      this.cancelSweep = this.schedule(() => void run(), SWEEP_INTERVAL_MS);
    };
    void run();
  }

  /** Stops the periodic sweep (on shutdown). */
  stop() {
    this.cancelSweep?.();
    this.cancelSweep = null;
    for (const cancel of this.botTimers.values()) cancel();
    this.botTimers.clear();
  }

  async recover(): Promise<void> {
    for (const phase of ['lobby', 'auction', 'awaiting_roll', 'awaiting_buy_decision', 'awaiting_end_turn', 'resolving_debt'] as const) {
      for (const id of await this.repo.gameIdsInPhase(phase)) {
        const game = await this.repo.get(id);
        if (!game) continue;
        if (this.applyDueNow(game)) await this.tick(id);
        else this.arm(game);
        if (game.options.sandbox) this.scheduleBots(game); // a restart must not leave a bot game waiting for a move nobody will make
      }
    }
    this.startSweeping();
  }

  /** Applies the room rules after the roster changed: sets or clears the countdown, or starts the game now. */
  private settleRoster(game: GameState, change: 'joined' | 'left'): ActionResult {
    const { state, startNow } = updateCountdown(game, this.now(), change);
    const events: GameEvent[] = state.startsAt !== game.startsAt && !startNow ? [{ type: 'countdown_changed', startsAt: state.startsAt }] : [];
    if (!startNow) return { state, events };
    const started = startGame(state, this.random);
    return { state: started.state, events: [...events, ...started.events] };
  }

  // ---- The event feed ----

  /** Tells live listeners about new events. */
  private publish(gameId: string, records: EventRecord[]) {
    if (records.length === 0) return;
    for (const listener of this.listeners.get(gameId) ?? []) listener(records);
  }

  /** Calls `listener` with each batch of new events for the game until the returned function is called. */
  subscribe(gameId: string, listener: (records: EventRecord[]) => void): () => void {
    const set = this.listeners.get(gameId) ?? new Set();
    set.add(listener);
    this.listeners.set(gameId, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(gameId);
    };
  }

  /**
   * The game's events after `afterSeq`, oldest first. With `waitMs` > 0 and nothing new yet, waits
   * up to that long for the next event (long polling), so a client hears about an event within moments
   * without hammering the server. `signal` ends the wait early (the client went away).
   */
  async events(gameId: string, afterSeq: number, limit: number, waitMs = 0, signal?: AbortSignal): Promise<{ events: EventRecord[]; lastSeq: number }> {
    const game = await this.loadFresh(gameId); // 404 for an unknown game; applies anything that came due
    // Listen before looking, so an event landing in between cannot be missed.
    let wake: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => (wake = resolve));
    const unsubscribe = waitMs > 0 ? this.subscribe(gameId, () => wake()) : () => undefined;
    try {
      let events = await this.repo.eventsAfter(gameId, afterSeq, limit);
      if (events.length === 0 && waitMs > 0 && !signal?.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, waitMs);
          const done = () => (clearTimeout(timer), resolve());
          void arrived.then(done);
          signal?.addEventListener('abort', done, { once: true });
        });
        events = await this.repo.eventsAfter(gameId, afterSeq, limit);
      }
      const lastSeq = events.length > 0 ? events[events.length - 1]!.seq : Math.max(afterSeq, (await this.load(gameId).catch(() => game)).eventSeq);
      return { events, lastSeq };
    } finally {
      unsubscribe();
    }
  }

  /** Games being played right now (started, not finished), oldest first. At most `limit`; `total` counts them all. */
  async liveGames(limit = 100): Promise<{ games: GameSummary[]; total: number }> {
    const ids = await this.repo.gameIdsInProgress();
    const games: GameSummary[] = [];
    for (const id of ids.slice(0, limit)) {
      const game = await this.repo.get(id);
      if (!game || game.phase === 'lobby' || game.phase === 'finished') continue;
      games.push({
        id: game.id,
        phase: game.phase,
        currentPlayerId: game.players[game.currentPlayerIndex]?.id ?? '',
        eventSeq: game.eventSeq,
        sandbox: game.options.sandbox,
        players: game.players.map((p) => ({ id: p.id, name: p.name, token: p.token, cash: p.cash, bankrupt: p.bankrupt, left: p.left })),
      });
    }
    return { games, total: ids.length };
  }

  /** Open rooms: lobbies with at least one player and a seat free. Fullest first, then oldest. */
  async rooms(): Promise<RoomSummary[]> {
    const now = this.now();
    const rooms: RoomSummary[] = [];
    for (const id of await this.repo.gameIdsInPhase('lobby')) {
      const game = await this.repo.get(id);
      if (!game || game.phase !== 'lobby' || game.players.length === 0 || game.players.length >= game.options.maxPlayers) continue;
      if (countdownDue(game, now)) continue; // about to start
      rooms.push({
        id: game.id,
        players: game.players.map((p) => ({ id: p.id, name: p.name })),
        playerCount: game.players.length,
        minPlayers: 2,
        maxPlayers: game.options.maxPlayers,
        startsAt: game.startsAt,
        secondsUntilStart: game.startsAt === null ? null : Math.max(0, Math.ceil((game.startsAt - now) / 1000)),
        status: game.startsAt === null ? 'waiting_for_players' : 'starting',
        sandbox: game.options.sandbox,
      });
    }
    return rooms.map((room, i) => ({ room, i })).sort((a, b) => b.room.playerCount - a.room.playerCount || a.i - b.i).map((x) => x.room);
  }

  /** Registers a new player. The only requirement is a name nobody else has (ignoring case and spacing). */
  async register(name: string): Promise<{ playerId: string; name: string; token: string; tokenExpiresAt: number | null }> {
    if (await this.repo.isNameBanned(name)) throw new EngineError('NAME_BANNED', 'That name has been banned by the tournament organiser');
    const id = randomUUID();
    const token = randomUUID(); // secret: shown once, stored only as a hash
    const tokenExpiresAt = this.newExpiry();
    if ((await this.repo.registerPlayer({ id, name, token, tokenExpiresAt })) === 'name_taken') {
      throw new EngineError('NAME_TAKEN', `The name "${name}" is already registered`);
    }
    return { playerId: id, name, token, tokenExpiresAt };
  }

  private newExpiry(): number | null {
    return this.tokenTtlMs > 0 ? this.now() + this.tokenTtlMs : null;
  }

  /**
   * Resolves a bearer token to a registered player. Every route except registration needs this.
   * A token lasts `tokenTtlMs` from its last use, so a player who keeps playing never lapses. The
   * expiry is pushed forward at most about once an hour, so most requests cost no write.
   */
  async authenticate(token: string | undefined): Promise<AuthenticatedPlayer> {
    const player = token ? await this.repo.findPlayerByToken(token) : undefined;
    if (!player) throw new EngineError('NOT_REGISTERED', 'Register first, then send your token as "Authorization: Bearer <token>"');
    const ttl = this.tokenTtlMs;
    if (ttl <= 0) return player; // expiry is off, so a stored expiry from an earlier setting is ignored
    const now = this.now();
    if (player.tokenExpiresAt !== null && player.tokenExpiresAt <= now) {
      throw new EngineError('TOKEN_EXPIRED', 'Your token expired because it was not used for too long. Register again to get a new one');
    }
    const refreshEvery = Math.min(3_600_000, ttl / 10);
    if (player.tokenExpiresAt === null || player.tokenExpiresAt - now < ttl - refreshEvery) {
      const tokenExpiresAt = now + ttl;
      await this.repo.setTokenExpiry(player.id, tokenExpiresAt);
      return { ...player, tokenExpiresAt };
    }
    return player;
  }

  /** Issues a new token and kills the old one at once, for a player who thinks theirs leaked. */
  async rotateToken(player: RegisteredPlayer): Promise<{ token: string; tokenExpiresAt: number | null }> {
    const token = randomUUID();
    const tokenExpiresAt = this.newExpiry();
    await this.repo.replaceToken(player.id, token, tokenExpiresAt);
    return { token, tokenExpiresAt };
  }

  /** A page of the leaderboard, plus the caller's own row (null until they have finished a game). */
  async leaderboard(player: RegisteredPlayer, limit: number, offset: number, scope: LeaderboardScope = 'real') {
    const [{ entries, total }, you] = await Promise.all([this.repo.leaderboard(limit, offset, scope), this.repo.leaderboardEntry(player.id, scope)]);
    return { entries, total, you: you ?? null };
  }

  /** The caller's identity and the unfinished game they are still playing in, if any. */
  async me(player: AuthenticatedPlayer) {
    return { playerId: player.id, name: player.name, tokenExpiresAt: player.tokenExpiresAt, activeGameId: (await this.activeGame(player.id))?.id ?? null };
  }

  /** The unfinished game this player is still in. Bankrupt players are out, so they are free to join another. */
  private async activeGame(playerId: string): Promise<GameState | undefined> {
    for (const gameId of await this.repo.unfinishedGameIds(playerId)) {
      const game = await this.repo.get(gameId);
      if (game && game.phase !== 'finished' && game.players.some((p) => p.id === playerId && !p.bankrupt)) return game;
    }
    return undefined;
  }

  async join(gameId: string, player: RegisteredPlayer, piece: string) {
    // The per-player lock stops one player joining two games at once; the per-game lock orders joins to one game.
    return this.withLock(`player:${player.id}`, () => this.joinLocked(gameId, player, piece));
  }

  /** The join itself. The caller holds the player's lock. */
  private async joinLocked(gameId: string, player: RegisteredPlayer, piece: string) {
    return this.withLock(gameId, async () => {
      const found = await this.load(gameId);
      // A room whose countdown ran out starts first: it no longer takes players.
      const game = countdownDue(found, this.now()) ? startGame(found, this.random).state : found;
      const current = await this.activeGame(player.id);
      if (current && current.id !== gameId) {
        throw new EngineError('ALREADY_IN_GAME', `You are already playing in game ${current.id}; finish it (or go bankrupt) before joining another. GET /me shows it.`);
      }
      // Joining the game you are already in is a rejoin, not an error: a client that crashed or lost its connection
      // can simply ask again and carry on. Nothing changes, so there are no events.
      if (current) return { playerId: player.id, rejoined: true, ...this.view(game), events: [] as GameEvent[] };
      await this.requireAllowed(game.options.sandbox); // a room left over from the other mode takes no new players
      const { state: seated } = addPlayer(game, player.name, piece, player.id); // also refuses a second seat, and a full or started room
      const withBots = this.seatBots(seated);
      const roster = this.settleRoster(withBots.state, 'joined');
      const committed = await this.commit(roster.state, [{ type: 'player_joined', playerId: player.id, name: player.name }, ...withBots.events, ...roster.events], player.id);
      return { playerId: player.id, rejoined: false, ...this.view(committed.state), events: committed.events };
    });
  }

  /**
   * Puts the player in the fullest open room (it then starts sooner), or in a new room if none is open.
   * Rooms that fill or start while we try are skipped.
   */
  async quickJoin(player: RegisteredPlayer, piece: string, newRoomOptions: Partial<GameOptions> = {}) {
    return this.withLock('quick-join', () =>
      this.withLock(`player:${player.id}`, async () => {
        // Already in an unfinished game: that is the one room you may be in, so quick-join takes you back to it.
        const current = await this.activeGame(player.id);
        if (current) return { roomCreated: false, rejoined: true, playerId: player.id, ...this.view(current), events: [] as GameEvent[] };
        await this.requireAllowed(false); // quick-join only ever seats a player in a tournament room
        // Every room is listed, but a sandbox room is somebody's test bench: a stranger is never matched into it
        for (const room of (await this.rooms()).filter((r) => !r.sandbox)) {
          try {
            return { roomCreated: false, ...(await this.joinLocked(room.id, player, piece)) };
          } catch (e) {
            if (!(e instanceof EngineError) || (e.code !== 'GAME_FULL' && e.code !== 'INVALID_PHASE')) throw e;
          }
        }
        const created = createGame(newRoomOptions);
        await this.repo.save(created);
        return { roomCreated: true, ...(await this.joinLocked(created.id, player, piece)) };
      }),
    );
  }

  /**
   * Step one of leaving: changes nothing, and says what leaving would cost. The returned code must be
   * sent back to `confirmLeave` within LEAVE_CONFIRMATION_SECONDS. Asking again replaces the old code.
   */
  async requestLeave(gameId: string, playerId: string): Promise<LeaveConfirmation> {
    const game = await this.loadFresh(gameId);
    const me = game.players.find((p) => p.id === playerId);
    if (!me) throw new EngineError('NOT_IN_GAME', 'You have not joined this game');
    if (!availableActions(game, playerId).includes('leave_game')) {
      throw new EngineError('INVALID_PHASE', game.phase === 'finished' ? 'The game is over' : 'You are already out of this game');
    }
    const now = this.now();
    for (const [key, pending] of this.pendingLeaves) if (pending.expiresAt <= now) this.pendingLeaves.delete(key);
    const code = randomUUID();
    this.pendingLeaves.set(`${gameId}:${playerId}`, { code, expiresAt: now + LEAVE_CONFIRMATION_SECONDS * 1000 });

    const owned = game.properties.filter((p) => p.ownerId === playerId);
    const debt = game.debts.find((d) => d.debtorId === playerId);
    const inLobby = game.phase === 'lobby';
    const forfeits = {
      cash: inLobby ? 0 : me.cash,
      properties: inLobby ? [] : owned.map((p) => p.spaceIndex),
      buildings: inLobby ? 0 : owned.reduce((n, p) => n + p.buildings, 0),
      getOutOfJailCards: inLobby ? 0 : me.getOutOfJailCards,
    };
    const assetsGoTo = debt?.creditorId ?? null;
    const message = inLobby
      ? 'You will be removed from this game. You can join it or another game again afterwards.'
      : `Leaving is permanent and forfeits everything you own: $${forfeits.cash} cash and ${forfeits.properties.length} propert${forfeits.properties.length === 1 ? 'y' : 'ies'}` +
        ` (with ${forfeits.buildings} building${forfeits.buildings === 1 ? '' : 's'}) go to ${assetsGoTo ? 'the player you owe' : 'the bank, and the properties are put up for auction'}. Are you sure?`;
    return {
      confirmationRequired: true,
      confirmationCode: code,
      expiresInSeconds: LEAVE_CONFIRMATION_SECONDS,
      message,
      inLobby,
      forfeits,
      assetsGoTo,
      confirmWith: `POST /api/v1/games/${gameId}/leave/confirm`,
    };
  }

  /** Step two: leaves the game, but only with the live, unused code from `requestLeave`. */
  async confirmLeave(gameId: string, playerId: string, code: string) {
    const key = `${gameId}:${playerId}`;
    const pending = this.pendingLeaves.get(key);
    if (!pending || pending.code !== code || pending.expiresAt <= this.now()) {
      if (pending && pending.expiresAt <= this.now()) this.pendingLeaves.delete(key);
      throw new EngineError('LEAVE_NOT_CONFIRMED', 'Nothing to confirm: ask to leave first (POST .../leave), then confirm with the code it returns before it expires');
    }
    this.pendingLeaves.delete(key); // single use
    return this.act(gameId, playerId, { type: 'leave_game' });
  }

  async act(gameId: string, playerId: string, action: Action): Promise<GameView & { events: GameEvent[] }> {
    return this.withLock(gameId, async () => {
      const found = await this.load(gameId);
      // Whatever has come due (a room's start, a bidder who ran out of time) is applied before this action.
      const due = this.applyDue(found);
      const game = due ? due.state : found;
      const dueEvents = due ? due.events : [];
      try {
        if (!game.players.some((p) => p.id === playerId)) throw new EngineError('NOT_IN_GAME', 'You have not joined this game');
        const result = applyAction(game, playerId, action, this.random);
        // Someone leaving a lobby changes the room: the countdown may have to stop.
        // Acting for themselves ends a player's run of missed turns.
        const alive = showsLife(action.type) ? clearMissedTurns(result.state, playerId) : result.state;
        const roster = game.phase === 'lobby' && action.type === 'leave_game' ? this.settleRoster(alive, 'left') : { state: alive, events: [] };
        const committed = await this.commit(roster.state, [...dueEvents, ...result.events, ...roster.events], undefined, { playerId, type: action.type });
        return { ...this.view(committed.state), events: committed.events };
      } catch (e) {
        // A late action can be refused (its turn already passed), but the timeout that passed it still stands.
        if (due) await this.commit(due.state, due.events);
        throw e;
      }
    });
  }

  // ---- Built-in bots (sandbox rooms) ----

  /**
   * Fills a sandbox room with its bots when the first person sits down. Bots are seated by the engine, not
   * registered: they have no token and cannot be reached over the API. Seating them only once keeps a second
   * human joining later from getting more.
   */
  private seatBots(game: GameState): ActionResult {
    const { sandbox, bots, maxPlayers } = game.options;
    if (!sandbox || bots <= 0 || game.players.some((p) => p.bot)) return { state: game, events: [] };
    let state = game;
    const events: GameEvent[] = [];
    const taken = new Set(game.players.map((p) => p.name.toLowerCase()));
    const pieces = BOT_PIECES.filter((piece) => !game.players.some((p) => p.token === piece));
    // Never more than the room has seats for, and never a name or piece a human already has
    const names = BOT_NAMES.map((n) => `Bot ${n}`).filter((n) => !taken.has(n.toLowerCase()));
    for (let i = 0; i < Math.min(bots, maxPlayers - game.players.length) && i < names.length; i++) {
      const name = names[i]!;
      state = addPlayer(state, name, pieces[i] ?? `bot${i + 1}`, botId(name), true).state;
      events.push({ type: 'player_joined', playerId: botId(name), name });
    }
    return { state, events };
  }

  /** The bots in a game that can still act. */
  private liveBots(game: GameState) {
    return game.players.filter((p) => p.bot && !p.bankrupt && !p.left);
  }

  /** Arranges for the bots to look at the game after their pause. Called after every change to a sandbox game. */
  private scheduleBots(game: GameState) {
    const id = game.id;
    if (this.botTimers.has(id) || game.phase === 'finished') return;
    if (this.liveBots(game).length === 0 && !game.players.some((p) => p.bot)) return;
    this.botTimers.set(
      id,
      this.schedule(() => {
        this.botTimers.delete(id);
        void this.botStep(id).catch(() => undefined);
      }, game.options.botDelayMs),
    );
  }

  /** Whether a person is still in the game: a room with only bots left in it has no reason to go on. */
  private hasHuman(game: GameState): boolean {
    return game.players.some((p) => !p.bot && !p.left && !p.bankrupt);
  }

  /**
   * One bot move. Each change to a sandbox game schedules the next step, so the bots play on until
   * it is somebody else's move. They use the same `act` as a person, so every rule and timer applies to them.
   */
  private async botStep(gameId: string): Promise<void> {
    const game = await this.repo.get(gameId);
    if (!game || !game.options.sandbox || game.phase === 'finished') return;
    if (!this.hasHuman(game)) {
      // Everybody who came to test has gone: end the room instead of letting the bots play each other for nobody.
      await this.withLock(gameId, async () => {
        const now = await this.repo.get(gameId);
        if (now && now.phase !== 'finished' && !this.hasHuman(now)) {
          const result = abortGame(now);
          await this.commit(result.state, result.events);
        }
      });
      return;
    }
    if (game.phase === 'lobby') return;
    const view = this.view(game);
    for (const bot of this.liveBots(game)) {
      const move = decide(view, bot.id);
      if (!move) continue;
      try {
        await this.act(gameId, bot.id, toAction(move));
        this.botFailures.delete(gameId);
      } catch (e) {
        if (!(e instanceof EngineError)) throw e;
        // The picture was stale (a timer fired, say). Look again, but give up on a game where it keeps happening.
        const failures = (this.botFailures.get(gameId) ?? 0) + 1;
        this.botFailures.set(gameId, failures);
        if (failures < 5) {
          const fresh = await this.repo.get(gameId);
          if (fresh) this.scheduleBots(fresh);
        }
      }
      return; // the change schedules the next step
    }
  }

  // ---- Organiser tools: what the admin API calls. Nothing here is reachable with a player token. ----

  /** Takes effect for new rooms and seats at once; games already going are left to finish. */
  async adminSetGameMode(mode: GameMode) {
    await this.repo.setGameMode(mode);
    return { mode };
  }

  /** Counts for the dashboard's front page. */
  async adminOverview() {
    const games: Record<string, number> = {};
    for (const phase of ALL_PHASES) games[phase] = (await this.repo.gameIdsInPhase(phase)).length;
    const [players, bans, real, sandbox] = await Promise.all([
      this.repo.listPlayers(), this.repo.bannedNames(), this.repo.leaderboard(1, 0, 'real'), this.repo.leaderboard(1, 0, 'sandbox'),
    ]);
    return { gameMode: await this.gameMode(), games, players: players.length, bannedNames: bans, leaderboardPlayers: { real: real.total, sandbox: sandbox.total } };
  }

  /** Every game in any phase, oldest first within a phase. At most `limit`. */
  async adminGames(limit = 500) {
    const out: { id: string; phase: GamePhase; sandbox: boolean; startsAt: number | null; eventSeq: number; players: { id: string; name: string; bankrupt: boolean; left: boolean }[] }[] = [];
    for (const phase of ALL_PHASES) {
      for (const id of await this.repo.gameIdsInPhase(phase)) {
        const g = await this.repo.get(id);
        if (!g) continue;
        out.push({ id: g.id, phase: g.phase, sandbox: g.options.sandbox, startsAt: g.startsAt, eventSeq: g.eventSeq, players: g.players.map((p) => ({ id: p.id, name: p.name, bankrupt: p.bankrupt, left: p.left })) });
      }
    }
    return { games: out.slice(0, limit), total: out.length };
  }

  /** Starts a running game over with the same players. See `restartGame`. */
  async adminRestartGame(gameId: string) {
    return this.withLock(gameId, async () => {
      const result = restartGame(await this.load(gameId), this.random);
      const committed = await this.commit(result.state, result.events);
      return { ...this.view(committed.state), events: committed.events };
    });
  }

  /** Ends a game with no result: nobody is scored and every player is free to join another. */
  async adminAbortGame(gameId: string) {
    return this.withLock(gameId, async () => {
      const result = abortGame(await this.load(gameId));
      const committed = await this.commit(result.state, result.events);
      return { ...this.view(committed.state), events: committed.events };
    });
  }

  /** Removes a game and its events altogether. Results already recorded for it stay on the leaderboard. */
  async adminDeleteGame(gameId: string) {
    return this.withLock(gameId, async () => {
      if (!(await this.repo.deleteGame(gameId))) throw new EngineError('GAME_NOT_FOUND', `Game ${gameId} not found`);
      this.disarm(gameId);
      this.listeners.delete(gameId);
      return { deleted: gameId };
    });
  }

  /**
   * Wipes the history: every finished game with its events, and every recorded result (including those
   * of games already cleaned up). Games still being played, open rooms and registered players stay.
   */
  async adminDeletePlayedGames() {
    let deletedGames = 0;
    for (const id of await this.repo.gameIdsInPhase('finished')) {
      try {
        await this.adminDeleteGame(id);
        deletedGames++;
      } catch (e) {
        if (!(e instanceof EngineError && e.code === 'GAME_NOT_FOUND')) throw e; // the retention sweep got there first
      }
    }
    return { deletedGames, clearedResults: await this.repo.clearResults('all') };
  }

  async adminPlayers() {
    const players = await this.repo.listPlayers();
    return { players: await Promise.all(players.map(async (p) => ({ ...p, activeGameId: (await this.activeGame(p.id))?.id ?? null }))) };
  }

  /**
   * Takes a player out of the tournament: they leave every unfinished game (as if they had confirmed
   * leaving: their assets go to the bank or their creditor), their token stops working, and with `ban`
   * their name cannot be registered again. What they scored stays on the leaderboard (clear it separately).
   */
  async adminRemovePlayer(playerId: string, ban: boolean) {
    const player = (await this.repo.listPlayers()).find((p) => p.id === playerId);
    if (!player) throw new EngineError('UNKNOWN_PLAYER', `No registered player has the id ${playerId}`);
    const left: string[] = [];
    for (const gameId of await this.repo.unfinishedGameIds(playerId)) {
      try {
        await this.act(gameId, playerId, { type: 'leave_game' });
        left.push(gameId);
      } catch (e) {
        if (!(e instanceof EngineError)) throw e; // already out of that game: nothing to do
      }
    }
    await this.repo.deletePlayer(playerId);
    if (ban) await this.repo.banName(player.name);
    return { removedPlayerId: playerId, name: player.name, banned: ban, leftGames: left };
  }

  async adminUnban(name: string) {
    if (!(await this.repo.unbanName(name))) throw new EngineError('UNKNOWN_PLAYER', `"${name}" is not banned`);
    return { unbanned: name };
  }

  /** Deletes recorded results: of real games, of sandbox games, or all. */
  async adminClearLeaderboard(scope: LeaderboardScope) {
    return { scope, clearedResults: await this.repo.clearResults(scope) };
  }
}

/** The engine action a bot's chosen move stands for. */
function toAction(move: Move): Action {
  switch (move.type) {
    case 'roll': return { type: 'roll_dice' };
    case 'use_jail_card': return { type: 'use_jail_card' };
    case 'buy': return { type: 'buy_property' };
    case 'decline': return { type: 'decline_property' };
    case 'bid': return { type: 'auction_bid', amount: move.amount };
    case 'pass_auction': return { type: 'auction_pass' };
    case 'pay_debt': return { type: 'pay_debt' };
    case 'sell_building': return { type: 'sell_building', spaceIndex: move.spaceIndex };
    case 'mortgage': return { type: 'mortgage_property', spaceIndex: move.spaceIndex };
    case 'unmortgage': return { type: 'unmortgage_property', spaceIndex: move.spaceIndex };
    case 'build': return { type: 'build', spaceIndex: move.spaceIndex };
    case 'declare_bankruptcy': return { type: 'declare_bankruptcy' };
    case 'end_turn': return { type: 'end_turn' };
    case 'propose_trade': return { type: 'propose_trade', toPlayerId: move.offer.toPlayerId, give: asAssets(move.offer.give), receive: asAssets(move.offer.receive) };
    case 'accept_trade': return { type: 'accept_trade', tradeId: move.tradeId };
    case 'reject_trade': return { type: 'reject_trade', tradeId: move.tradeId };
  }
}

/** The bot's trade assets use plain strings for deck names; the engine checks them when the trade is proposed. */
const asAssets = (a: BotAssets): TradeAssets => ({ ...a, jailCards: a.jailCards as DeckName[] });
