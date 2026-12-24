import { createHash } from 'node:crypto';
import type { GameEvent, GamePhase, GameState } from '../engine/index.js';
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

/**
 * Persistence seam. Implementations: in-memory (tests, throwaway servers) and SQLite.
 * Game actions are serialised per game by GameService, so implementations need not lock.
 */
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
  registerPlayer(player: RegisteredPlayer & { token: string }): Promise<'ok' | 'name_taken'>;
  /** Resolves a secret token to its registered player, or undefined if unknown. */
  findPlayerByToken(token: string): Promise<RegisteredPlayer | undefined>;
  /** Ids of the games this player has joined that are not finished (they may still be bankrupt in them). */
  unfinishedGameIds(playerId: string): Promise<string[]>;
  /** Ids of games currently in the given phase (open rooms, running auctions), oldest first. */
  gameIdsInPhase(phase: GamePhase): Promise<string[]>;
  /**
   * Deletes what the policy says is no longer wanted, judged by when each game last changed. Deleting
   * a game removes its events and seats too, so its players are free to join another game.
   */
  sweep(policy: RetentionPolicy, nowMs: number): Promise<SweepResult>;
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
  private names = new Set<string>(); // name keys
  private members = new Map<string, Set<string>>(); // player id -> game ids
  private events = new Map<string, EventRecord[]>(); // game id -> its feed
  private touched = new Map<string, number>(); // game id -> when it last changed

  /** `clock` says what time it is; tests inject one. */
  constructor(private clock: () => number = Date.now) {}

  async get(id: string) {
    return this.games.get(id);
  }

  async save(state: GameState, joiningPlayerId?: string, events: EventRecord[] = []) {
    this.games.set(state.id, state);
    this.touched.set(state.id, this.clock());
    if (events.length > 0) this.events.set(state.id, [...(this.events.get(state.id) ?? []), ...events]);
    if (joiningPlayerId) {
      const set = this.members.get(joiningPlayerId) ?? new Set<string>();
      set.add(state.id);
      this.members.set(joiningPlayerId, set);
    }
  }

  async registerPlayer({ id, name, token }: RegisteredPlayer & { token: string }) {
    const key = nameKey(name);
    if (this.names.has(key)) return 'name_taken' as const;
    this.names.add(key);
    this.players.set(id, { id, name });
    this.byToken.set(hashToken(token), id);
    return 'ok' as const;
  }

  async findPlayerByToken(token: string) {
    const id = this.byToken.get(hashToken(token));
    return id ? this.players.get(id) : undefined;
  }

  async gameIdsInPhase(phase: GamePhase) {
    return [...this.games.values()].filter((g) => g.phase === phase).map((g) => g.id);
  }

  async eventsAfter(gameId: string, afterSeq: number, limit: number) {
    return (this.events.get(gameId) ?? []).filter((e) => e.seq > afterSeq).slice(0, limit);
  }

  async unfinishedGameIds(playerId: string) {
    return [...(this.members.get(playerId) ?? [])].filter((g) => this.games.get(g)?.phase !== 'finished');
  }

  async sweep(policy: RetentionPolicy, nowMs: number): Promise<SweepResult> {
    const result: SweepResult = { eventsPruned: 0, finished: [], lobbies: [], idle: [] };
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
    return result;
  }
}
