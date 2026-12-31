// Signs in, then plays whatever game it is asked to, by itself, to the end.
import type { PlayRequest, Settings } from '../settings.js';
import type { StatsDb } from '../stats/db.js';
import type { Store } from '../store.js';
import { ApiError, EngineClient, sleep, type LeaveConfirmation, type Room } from './client.js';
import { describe } from './describe.js';
import { decide, moveKey, newMemory, type GameMemory, type Move } from './strategy.js';
import type { GameView } from './types.js';

export type Status = 'idle' | 'connecting' | 'waiting' | 'playing' | 'retrying';

export interface LogLine {
  at: number;
  text: string;
  mine: boolean;
}

const LOG_LIMIT = 200;
const LONG_POLL_SECONDS = 20;
/** Errors that retrying cannot fix: the person has to change something. */
const FATAL = new Set(['NAME_TAKEN', 'NAME_BANNED', 'VALIDATION_ERROR']);
const STALE_TOKEN = new Set(['NOT_REGISTERED', 'TOKEN_EXPIRED']);

export interface Lobby {
  rooms: Room[];
  activeGameId: string | null;
}

/** Settings used for one run in place of the saved ones. Such a run plays a single game. */
export type Overrides = Pick<Settings, 'strategy' | 'moveDelayMs' | 'opponentDelayMs'>;

const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : '');

export class BotRunner {
  status: Status = 'idle';
  error: string | null = null;
  view: GameView | null = null;
  playerId: string | null = null;
  log: LogLine[] = [];
  private controller: AbortController | null = null;
  private loopDone: Promise<void> = Promise.resolve();
  private signingIn: Promise<void> | null = null;
  /** A registration the engine refused, so that polling the lobby does not keep spending the rate limit on it. */
  private refusedName: { key: string; error: ApiError } | null = null;

  private syncing = false;
  private overrides: Overrides | null = null;

  constructor(
    private readonly store: Store,
    private readonly stats: StatsDb,
  ) {}

  private get settings(): Settings {
    return { ...this.store.settings, ...this.overrides };
  }

  get running(): boolean {
    return this.controller !== null;
  }

  start(request: PlayRequest, overrides: Overrides | null = null): void {
    if (this.running) throw new ApiError(409, 'ALREADY_RUNNING', 'The bot is already playing. Stop it first.');
    this.overrides = overrides;
    // Resuming carries on with what was asked for before. A batch's games are not repeated by hand.
    if (request.kind !== 'resume') this.store.saveRequest(overrides ? undefined : request);
    const controller = new AbortController();
    this.controller = controller;
    this.error = null;
    this.view = null;
    this.status = 'connecting';
    this.note('Bot started');
    const previous = this.loopDone;
    this.loopDone = previous.then(() => this.run(controller, request));
  }

  async stop(): Promise<void> {
    if (!this.controller) return;
    this.controller.abort();
    this.controller = null;
    this.status = 'idle';
    this.note('Bot stopped');
    await this.loopDone;
  }

  /** Registers if needed, then reports the open rooms and whether the bot is already seated somewhere. */
  async lobby(): Promise<Lobby> {
    return this.signedIn(async (client) => {
      const [{ rooms }, { activeGameId }] = await Promise.all([client.rooms(), client.me()]);
      return { rooms, activeGameId };
    });
  }

  async askToLeave(): Promise<LeaveConfirmation> {
    return this.signedIn(async (client) => client.askToLeave(await this.seatedIn(client)));
  }

  /** Stops first, or the loop would carry on in the game being left. */
  async confirmLeave(code: string): Promise<void> {
    const client = this.client();
    const gameId = await this.seatedIn(client);
    await this.stop();
    await client.confirmLeave(gameId, code);
    const after = await client.view(gameId).catch(() => null);
    // Leaving a lobby costs nothing, so it is not a game played.
    if (!after || after.state.phase === 'lobby') this.stats.forget(gameId);
    else {
      await this.collect(client, gameId, after);
      this.stats.markLeft(gameId);
    }
    this.note('Left the game');
    this.view = null;
  }

  /** Stops and walks out of the game, keeping no record of it. For games that should not count. */
  async abandon(): Promise<void> {
    await this.stop();
    const client = this.client();
    if (!this.store.credential()) return;
    const { activeGameId } = await client.me();
    if (!activeGameId) return;
    const { confirmationCode } = await client.askToLeave(activeGameId);
    await client.confirmLeave(activeGameId, confirmationCode);
    this.stats.forget(activeGameId);
  }

  client(signal?: AbortSignal): EngineClient {
    return new EngineClient(this.store.settings.engineUrl, this.store.credential()?.token, signal, (seconds) =>
      this.note(`The engine's rate limit was reached; waiting ${seconds}s`),
    );
  }

  private async seatedIn(client: EngineClient): Promise<string> {
    const { activeGameId } = await client.me();
    if (!activeGameId) throw new ApiError(409, 'NOT_IN_GAME', 'The bot is not in a game');
    return activeGameId;
  }

  /** Runs a call as the registered player, registering again if the engine no longer knows the token. */
  private async signedIn<T>(call: (client: EngineClient) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const client = this.client();
      await this.signIn(client);
      try {
        return await call(client);
      } catch (error) {
        if (attempt > 0 || !STALE_TOKEN.has(codeOf(error))) throw error;
        this.store.saveCredential(undefined);
      }
    }
  }

  private async run(controller: AbortController, asked: PlayRequest): Promise<void> {
    const { signal } = controller;
    let request = asked;
    let failures = 0;
    let played = 0;
    // Kept across retries, so a dropped connection resumes this game instead of asking for another.
    let gameId: string | null = null;
    while (!signal.aborted) {
      try {
        const client = this.client(signal);
        this.status = 'connecting';
        await this.signIn(client);
        const view: GameView = gameId ? await client.view(gameId) : await this.findGame(client, request);
        gameId = view.state.id;
        failures = 0;
        this.error = null;
        await this.play(client, view, signal);
        gameId = null;
        played++;
        const { keepPlaying, maxGames } = this.settings;
        // The resumed game is over: the next one is whatever was being played before the interruption.
        if (request.kind === 'resume') request = this.store.request ?? request;
        const repeatable = request.kind !== 'join' && request.kind !== 'resume';
        if (this.overrides || !keepPlaying || !repeatable || (maxGames > 0 && played >= maxGames)) break;
        await sleep(3000, signal);
      } catch (error) {
        if (signal.aborted) return;
        const code = codeOf(error);
        this.error = explain(error, this.store.settings.engineUrl);
        this.note(this.error);
        // Being refused a game (full, started, gone) is an answer to show, not something to keep retrying.
        const refused = !gameId && error instanceof ApiError && error.status < 500 && !STALE_TOKEN.has(code);
        if (refused || FATAL.has(code)) break;
        // The token lapsed or the engine lost its database: register afresh.
        if (STALE_TOKEN.has(code)) {
          this.store.saveCredential(undefined);
          gameId = null;
        }
        this.status = 'retrying';
        await sleep(Math.min(30_000, 1000 * 2 ** failures++), signal).catch(() => {});
      }
    }
    if (this.controller === controller) {
      this.controller = null;
      this.status = 'idle';
      this.note('Bot finished');
    }
  }

  private async signIn(client: EngineClient): Promise<void> {
    const saved = this.store.credential();
    if (saved) {
      this.playerId = saved.playerId;
      client.token = saved.token;
      return;
    }
    // Shared, so the lobby and the play loop cannot both try to register the name at once.
    this.signingIn ??= this.register().finally(() => (this.signingIn = null));
    await this.signingIn;
    client.token = this.store.credential()?.token;
  }

  private async register(): Promise<void> {
    const { engineUrl, name } = this.store.settings;
    const key = `${engineUrl}|${name}`;
    if (this.refusedName?.key === key) throw this.refusedName.error;
    try {
      const { playerId, token } = await this.client().register(name);
      this.store.saveCredential({ playerId, token });
      this.playerId = playerId;
      this.note(`Registered as ${name}`);
    } catch (error) {
      if (error instanceof ApiError && FATAL.has(error.code)) this.refusedName = { key, error };
      throw error;
    }
  }

  private async findGame(client: EngineClient, request: PlayRequest): Promise<GameView> {
    const { piece, opponentDelayMs } = this.settings;
    const { activeGameId } = await client.me();
    if (activeGameId) {
      this.note('Returning to the unfinished game');
      return client.view(activeGameId);
    }
    switch (request.kind) {
      case 'resume':
        throw new ApiError(409, 'NOT_IN_GAME', 'There is no unfinished game to resume');
      case 'join':
        return client.join(request.gameId, piece);
      case 'quick':
        return client.quickJoin(piece);
      case 'create': {
        const room = await client.createGame({ maxPlayers: request.maxPlayers });
        return client.join(room.state.id, piece);
      }
      case 'practice': {
        const room = await client.createGame({
          sandbox: true,
          maxPlayers: request.opponents + 1,
          botDelayMs: opponentDelayMs,
          startCountdownSeconds: 3,
        });
        return client.join(room.state.id, piece);
      }
    }
  }

  private async play(client: EngineClient, first: GameView, signal: AbortSignal): Promise<void> {
    const gameId = first.state.id;
    const meId = this.playerId as string;
    const memory = newMemory();
    let view = first;
    // Read from the first event, for the statistics; only the recent ones are shown in the log.
    let seq = 0;
    const logFrom = view.state.eventSeq - 30;
    this.stats.beginGame({
      gameId,
      meId,
      engineUrl: this.store.settings.engineUrl,
      strategy: JSON.stringify(this.settings.strategy),
      practice: view.state.options.sandbox,
    });
    let memorySeq = view.state.eventSeq;

    const readEvents = async (waitSeconds: number) => {
      const feed = await client.events(gameId, seq, waitSeconds);
      seq = feed.lastSeq;
      this.stats.addEvents(gameId, feed.events);
      // The feed is read from the first event, so this is right after rejoining a game too.
      for (const { event } of feed.events) {
        if (event.type === 'game_restarted') memory.lapsCompleted = 0;
        if (event.type === 'passed_go' && event.playerId === meId) memory.lapsCompleted++;
      }
      this.addEvents(feed.events.filter((e) => e.seq > logFrom), view, memory);
      return feed.events.length;
    };
    const catchUp = async () => {
      while (seq < view.state.eventSeq && (await readEvents(0)) > 0);
    };

    try {
      for (;;) {
        this.view = view;
        const { state } = view;
        const me = state.players.find((p) => p.id === meId);
        if (state.phase === 'finished' || !me || me.bankrupt) {
          await catchUp();
          return this.finish(view, meId);
        }
        this.status = state.phase === 'lobby' ? 'waiting' : 'playing';
        await catchUp();
        if (state.phase !== 'lobby') this.stats.update(view);
        if (state.eventSeq !== memorySeq) {
          memory.refused.clear();
          memorySeq = state.eventSeq;
        }

        const move = decide(view, meId, this.settings.strategy, memory);
        if (!move) {
          // Wait only if the state in hand is current. If the feed has moved past it, the events that made it
          // our turn may already be read, and waiting for more would run the turn clock down.
          if (seq <= view.state.eventSeq) await readEvents(LONG_POLL_SECONDS);
          view = await client.view(gameId);
          continue;
        }
        await sleep(this.settings.moveDelayMs, signal);
        view = await this.perform(client, gameId, move, memory);
      }
    } catch (error) {
      if (error instanceof ApiError && error.code === 'GAME_NOT_FOUND') {
        this.note('The game no longer exists');
        this.stats.markGone(gameId);
        this.view = null;
        return;
      }
      throw error;
    }
  }

  private async perform(client: EngineClient, gameId: string, move: Move, memory: GameMemory): Promise<GameView> {
    try {
      const view = await client.act(gameId, move.path, move.body);
      if (move.action === 'propose_trade') {
        const space = (move.body as { receive: { properties: number[] } }).receive.properties[0] as number;
        memory.offers.set(space, (memory.offers.get(space) ?? 0) + 1);
      }
      this.note(move.reason, true);
      const meId = this.playerId as string;
      this.stats.addMove(view, meId, move);
      if (move.action === 'end_turn') this.stats.snapshot(view);
      return view;
    } catch (error) {
      // Usually the game moved on first (a timer, another player). Do not try the same move again as things stand.
      if (!(error instanceof ApiError) || ![400, 403, 404, 409, 422].includes(error.status)) throw error;
      if (error.code === 'GAME_NOT_FOUND') throw error;
      memory.refused.add(moveKey(move));
      this.note(`Engine refused "${move.action}": ${error.message}`);
      return client.view(gameId);
    }
  }

  private finish(view: GameView, meId: string): void {
    this.view = view;
    this.stats.snapshot(view);
    this.stats.update(view);
    const { state } = view;
    const count = state.players.length;
    const out = state.eliminated?.indexOf(meId) ?? -1;
    const place = state.placements?.find((p) => p.playerId === meId)?.place ?? (out >= 0 ? count - out : null);
    this.note(place ? `Game over for the bot: place ${place} of ${count}` : 'Game ended without a result', true);
  }

  /** Follows games the bot is no longer playing (it went bankrupt, left or was stopped) to their end. */
  async sync(): Promise<void> {
    if (this.syncing || !this.store.credential()) return;
    this.syncing = true;
    try {
      const client = this.client();
      for (const { gameId } of this.stats.openGames(this.store.settings.engineUrl)) {
        if (this.running && this.view?.state.id === gameId) continue;
        try {
          await this.collect(client, gameId, await client.view(gameId));
        } catch (error) {
          if (codeOf(error) === 'GAME_NOT_FOUND') this.stats.markGone(gameId);
          // Anything else (engine down, token lapsed) is tried again next time.
        }
      }
    } finally {
      this.syncing = false;
    }
  }

  /** Stores any events not yet seen and brings the game's summary up to date. */
  private async collect(client: EngineClient, gameId: string, view: GameView): Promise<void> {
    let seq = this.stats.openGames(this.store.settings.engineUrl).find((g) => g.gameId === gameId)?.lastSeq ?? 0;
    for (;;) {
      const feed = await client.events(gameId, seq, 0);
      if (feed.events.length === 0) break;
      this.stats.addEvents(gameId, feed.events);
      seq = feed.lastSeq;
    }
    this.stats.update(view);
  }

  private addEvents(records: { at: number; event: { type: string } }[], view: GameView, memory: GameMemory): void {
    const names = new Map(view.state.players.map((p) => [p.id, p.name]));
    for (const { at, event } of records) {
      if (event.type === 'game_restarted') memory.offers.clear();
      const text = describe(event, names);
      if (text) this.log.push({ at, text, mine: false });
    }
    this.log = this.log.slice(-LOG_LIMIT);
  }

  private note(text: string, mine = false): void {
    this.log = [...this.log, { at: Date.now(), text, mine }].slice(-LOG_LIMIT);
  }
}

function explain(error: unknown, url: string): string {
  if (error instanceof ApiError) {
    if (error.code === 'NAME_TAKEN') return 'That name is already registered on this engine. Choose another name.';
    return error.message;
  }
  return `Cannot reach the engine at ${url} (${error instanceof Error ? error.message : String(error)})`;
}
