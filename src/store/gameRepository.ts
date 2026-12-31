import { createHash } from 'node:crypto';
import type { GameEvent, GamePhase, GameState } from '../engine/index.js';
import { inScope, rankEntries, totals, type GameResult, type LeaderboardEntry, type LeaderboardScope } from './leaderboard.js';
import type { RetentionPolicy, SweepResult } from './retention.js';

/** One entry of a game's event feed. `seq` counts 1, 2, 3 ... within the game and never repeats. */
export interface EventRecord {
  seq: number;
  /** When it happened (epoch milliseconds). */
  at: number;
  event: GameEvent;
}

/** A registered player: a unique name and a GUID identity that is the same in every game. */
export interface RegisteredPlayer {
  id: string;
  name: string;
}

/** A registered player as seen by authentication: who they are and when their token stops working. */
export interface AuthenticatedPlayer extends RegisteredPlayer {
  /** Epoch milliseconds; null when the token has no expiry (yet). */
  tokenExpiresAt: number | null;
}

/**
 * Persistence seam. Implementations: in-memory (tests, throwaway servers) and SQLite.
 * Game actions are serialised per game by GameService, so implementations need not lock.
 */
/** Which games may be started: practice games against bots, or real tournament games. */
export type GameMode = 'sandbox' | 'tournament';

export interface GameRepository {
  get(id: string): Promise<GameState | undefined>;
  /**
   * Stores the game. When `joiningPlayerId` is given the membership is stored in the same atomic
   * step, so a game and its roster can never disagree after a crash.
   */
  save(state: GameState, joiningPlayerId?: string, events?: EventRecord[]): Promise<void>;
  /** The game's events with `seq` greater than `afterSeq`, oldest first, at most `limit`. */
  eventsAfter(gameId: string, afterSeq: number, limit: number): Promise<EventRecord[]>;

  /** Stores a new player. Returns 'name_taken' (and stores nothing) if the name is already registered. */
  registerPlayer(player: RegisteredPlayer & { token: string; tokenExpiresAt: number | null }): Promise<'ok' | 'name_taken'>;
  /** Resolves a secret token to its registered player, or undefined if unknown. Does not check expiry. */
  findPlayerByToken(token: string): Promise<AuthenticatedPlayer | undefined>;
  /** Moves a player's token expiry (null = never). */
  setTokenExpiry(playerId: string, expiresAt: number | null): Promise<void>;
  /** Swaps the player's token for a new one; the old token stops working at once. */
  replaceToken(playerId: string, token: string, expiresAt: number | null): Promise<void>;
  /** Ids of the games this player has joined that are not finished (they may still be bankrupt in them). */
  unfinishedGameIds(playerId: string): Promise<string[]>;
  /** Ids of games currently in the given phase (open rooms, running auctions), oldest first. */
  gameIdsInPhase(phase: GamePhase): Promise<string[]>;
  /** Ids of games that have started and are not finished (everything but lobby and finished), oldest first. */
  gameIdsInProgress(): Promise<string[]>;
  /**
   * The leaderboard, best first. It is built from the results of finished games, which are written in
   * the same step as the game's final save and kept when the game is cleaned up.
   */
  leaderboard(limit: number, offset: number, scope?: LeaderboardScope): Promise<{ entries: LeaderboardEntry[]; total: number }>;
  /** One player's row (with their rank), or undefined if they have not finished a game. */
  leaderboardEntry(playerId: string, scope?: LeaderboardScope): Promise<LeaderboardEntry | undefined>;
  /**
   * Deletes what the policy says is no longer wanted, judged by when each game last changed. Deleting
   * a game removes its events and seats too, so its players are free to join another game.
   */
  sweep(policy: RetentionPolicy, nowMs: number): Promise<SweepResult>;

  // ---- Organiser tools (the admin API). Each is a plain data operation; the service decides when they are allowed. ----
  /** Removes a game with its events and seats. Recorded results stay. False if there was no such game. */
  deleteGame(id: string): Promise<boolean>;
  /** Every registered player, oldest first. */
  listPlayers(): Promise<{ id: string; name: string; createdAt: string | null }[]>;
  /** Removes a player and revokes their token. Their recorded results stay. False if there was no such player. */
  deletePlayer(id: string): Promise<boolean>;
  /** Deletes recorded results in the scope and says how many rows went. */
  clearResults(scope: LeaderboardScope): Promise<number>;
  /** Stops a name from registering (case and spacing ignored). */
  banName(name: string): Promise<void>;
  unbanName(name: string): Promise<boolean>;
  isNameBanned(name: string): Promise<boolean>;
  /** The banned names, as they were given. */
  bannedNames(): Promise<string[]>;
  /** The organiser's choice of which games may be played; undefined until one is made. */
  gameMode(): Promise<GameMode | undefined>;
  setGameMode(mode: GameMode): Promise<void>;
  close?(): Promise<void>;
}

/** Secrets are stored hashed, so a leaked database does not leak working credentials. */
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Names are unique ignoring case, surrounding space and Unicode look-alike forms ("Ann" = " ann "). */
export const nameKey = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

export class InMemoryGameRepository implements GameRepository {
  private games = new Map<string, GameState>();
  private players = new Map<string, RegisteredPlayer>(); // by id
  private byToken = new Map<string, string>(); // token hash -> player id
  private tokenHash = new Map<string, string>(); // player id -> current token hash
  private expiry = new Map<string, number | null>(); // player id -> token expiry
  private names = new Set<string>(); // name keys
  private members = new Map<string, Set<string>>(); // player id -> game ids
  private events = new Map<string, EventRecord[]>(); // game id -> its feed
  private touched = new Map<string, number>(); // game id -> when it last changed
  private banned = new Map<string, string>(); // name key -> name as given
  private joined = new Map<string, string>(); // player id -> when they registered
  private results = new Map<string, GameResult[]>(); // game id -> what each player earned (kept after the game is swept)

  /** `clock` says what time it is; tests inject one. */
  constructor(private clock: () => number = Date.now) {}

  async get(id: string) {
    return this.games.get(id);
  }

  async save(state: GameState, joiningPlayerId?: string, events: EventRecord[] = []) {
    this.games.set(state.id, state);
    this.touched.set(state.id, this.clock());
    if (state.phase === 'finished' && state.placements.length > 0 && !this.results.has(state.id)) {
      const at = this.clock();
      this.results.set(
        state.id,
        state.placements.map((p) => ({ gameId: state.id, playerId: p.playerId, name: p.name, place: p.place, players: state.placements.length, points: p.points, finishedAt: at, sandbox: state.options.sandbox })),
      );
    }
    if (events.length > 0) this.events.set(state.id, [...(this.events.get(state.id) ?? []), ...events]);
    if (joiningPlayerId) {
      const set = this.members.get(joiningPlayerId) ?? new Set<string>();
      set.add(state.id);
      this.members.set(joiningPlayerId, set);
    }
  }

  async registerPlayer({ id, name, token, tokenExpiresAt }: RegisteredPlayer & { token: string; tokenExpiresAt: number | null }) {
    const key = nameKey(name);
    if (this.names.has(key)) return 'name_taken' as const;
    this.names.add(key);
    this.players.set(id, { id, name });
    this.joined.set(id, new Date(this.clock()).toISOString());
    this.byToken.set(hashToken(token), id);
    this.tokenHash.set(id, hashToken(token));
    this.expiry.set(id, tokenExpiresAt);
    return 'ok' as const;
  }

  async findPlayerByToken(token: string) {
    const id = this.byToken.get(hashToken(token));
    const player = id ? this.players.get(id) : undefined;
    return player ? { ...player, tokenExpiresAt: this.expiry.get(player.id) ?? null } : undefined;
  }

  async setTokenExpiry(playerId: string, expiresAt: number | null) {
    if (this.players.has(playerId)) this.expiry.set(playerId, expiresAt);
  }

  async replaceToken(playerId: string, token: string, expiresAt: number | null) {
    const old = this.tokenHash.get(playerId);
    if (old) this.byToken.delete(old);
    this.byToken.set(hashToken(token), playerId);
    this.tokenHash.set(playerId, hashToken(token));
    this.expiry.set(playerId, expiresAt);
  }

  private standings(scope: LeaderboardScope): LeaderboardEntry[] {
    const byPlayer = new Map<string, GameResult[]>();
    for (const list of this.results.values()) for (const r of list.filter((x) => inScope(x, scope))) byPlayer.set(r.playerId, [...(byPlayer.get(r.playerId) ?? []), r]);
    const rows = [...byPlayer.values()].map((rs) => totals(rs.sort((a, b) => a.finishedAt - b.finishedAt))!);
    return rankEntries(rows);
  }

  async leaderboard(limit: number, offset: number, scope: LeaderboardScope = 'real') {
    const all = this.standings(scope);
    return { entries: all.slice(offset, offset + limit), total: all.length };
  }

  async leaderboardEntry(playerId: string, scope: LeaderboardScope = 'real') {
    return this.standings(scope).find((e) => e.playerId === playerId);
  }

  async gameIdsInPhase(phase: GamePhase) {
    return [...this.games.values()].filter((g) => g.phase === phase).map((g) => g.id);
  }

  async gameIdsInProgress() {
    return [...this.games.values()].filter((g) => g.phase !== 'lobby' && g.phase !== 'finished').map((g) => g.id);
  }

  async eventsAfter(gameId: string, afterSeq: number, limit: number) {
    return (this.events.get(gameId) ?? []).filter((e) => e.seq > afterSeq).slice(0, limit);
  }

  async unfinishedGameIds(playerId: string) {
    return [...(this.members.get(playerId) ?? [])].filter((g) => this.games.get(g)?.phase !== 'finished');
  }

  async sweep(policy: RetentionPolicy, nowMs: number): Promise<SweepResult> {
    const result: SweepResult = { eventsPruned: 0, finished: [], lobbies: [], idle: [], players: [] };
    const older = (id: string, ms: number) => ms > 0 && nowMs - (this.touched.get(id) ?? nowMs) >= ms;
    for (const game of [...this.games.values()]) {
      const bucket = game.phase === 'finished' && older(game.id, policy.finishedGameMs) ? result.finished
        : game.phase === 'lobby' && older(game.id, policy.idleLobbyMs) ? result.lobbies
        : game.phase !== 'finished' && game.phase !== 'lobby' && older(game.id, policy.idleGameMs) ? result.idle
        : null;
      if (bucket) {
        bucket.push(game.id);
        this.games.delete(game.id);
        this.events.delete(game.id);
        this.touched.delete(game.id);
        for (const set of this.members.values()) set.delete(game.id);
      } else if (game.phase === 'finished' && older(game.id, policy.finishedEventsMs)) {
        result.eventsPruned += this.events.get(game.id)?.length ?? 0;
        this.events.delete(game.id);
      }
    }
    if (policy.expiredPlayerMs > 0) {
      for (const [id, expiresAt] of [...this.expiry]) {
        if (expiresAt === null || nowMs - expiresAt < policy.expiredPlayerMs || (this.members.get(id)?.size ?? 0) > 0) continue;
        const player = this.players.get(id);
        if (player) this.names.delete(nameKey(player.name));
        const hash = this.tokenHash.get(id);
        if (hash) this.byToken.delete(hash);
        for (const map of [this.players, this.tokenHash, this.expiry, this.members]) map.delete(id);
        result.players.push(id);
      }
    }
    return result;
  }

  async deleteGame(id: string) {
    if (!this.games.delete(id)) return false;
    this.events.delete(id);
    this.touched.delete(id);
    for (const set of this.members.values()) set.delete(id);
    return true;
  }

  async listPlayers() {
    return [...this.players.values()].map((p) => ({ id: p.id, name: p.name, createdAt: this.joined.get(p.id) ?? null }));
  }

  async deletePlayer(id: string) {
    const player = this.players.get(id);
    if (!player) return false;
    this.names.delete(nameKey(player.name));
    const hash = this.tokenHash.get(id);
    if (hash) this.byToken.delete(hash);
    for (const map of [this.players, this.tokenHash, this.expiry, this.members, this.joined]) map.delete(id);
    return true;
  }

  async clearResults(scope: LeaderboardScope) {
    let removed = 0;
    for (const [gameId, list] of [...this.results]) {
      const keep = list.filter((r) => !inScope(r, scope));
      removed += list.length - keep.length;
      if (keep.length === 0) this.results.delete(gameId);
      else this.results.set(gameId, keep);
    }
    return removed;
  }

  async banName(name: string) {
    this.banned.set(nameKey(name), name);
  }

  async unbanName(name: string) {
    return this.banned.delete(nameKey(name));
  }

  async isNameBanned(name: string) {
    return this.banned.has(nameKey(name));
  }

  private mode: GameMode | undefined;

  async gameMode() {
    return this.mode;
  }

  async setGameMode(mode: GameMode) {
    this.mode = mode;
  }

  async bannedNames() {
    return [...this.banned.values()];
  }
}
