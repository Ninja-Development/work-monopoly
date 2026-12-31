import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { GameEvent, GamePhase, GameState } from '../engine/index.js';
import { hashToken, nameKey, type AuthenticatedPlayer, type EventRecord, type GameRepository, type RegisteredPlayer } from './gameRepository.js';
import type { GameMode } from './gameRepository.js';
import type { LeaderboardEntry, LeaderboardScope } from './leaderboard.js';
import type { RetentionPolicy, SweepResult } from './retention.js';

const SCHEMA_VERSION = 9;

/**
 * Stores each game as one JSON document, which keeps the engine's state shape free to evolve
 * without migrations for every field. The engine is the only reader or writer of that JSON.
 * Uses Node's built-in SQLite (no native dependency); a single server process owns the file.
 */
export class SqliteGameRepository implements GameRepository {
  private db: DatabaseSync;

  /** `path` is a file path, or ':memory:' for a private in-memory database. */
  /** `clock` says what time it is (for when a game last changed); tests inject one. */
  constructor(path: string, private clock: () => number = Date.now) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    try {
      // WAL keeps readers from blocking the writer and survives a crash mid-write.
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
      this.migrate();
    } catch (e) {
      this.db.close(); // do not leak the file handle when the database is unusable
      throw e;
    }
  }

  private migrate() {
    const { user_version: current } = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
    if (current > SCHEMA_VERSION) throw new Error(`Database schema v${current} is newer than this server supports (v${SCHEMA_VERSION})`);
    if (current < 1) {
      this.db.exec(`
        CREATE TABLE games (
          id TEXT PRIMARY KEY,
          state TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    }
    if (current < 2) {
      // v1 issued a token per game seat. Registration replaces that: players now have one identity.
      // Seats from v1 games have no registered owner, so those games cannot be continued.
      this.db.exec(`
        DROP TABLE IF EXISTS player_tokens;
        ALTER TABLE games ADD COLUMN finished INTEGER NOT NULL DEFAULT 0;
        UPDATE games SET finished = 1 WHERE json_extract(state, '$.phase') = 'finished';
        CREATE TABLE players (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          name_key TEXT NOT NULL UNIQUE,
          token_hash TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL
        );
        CREATE TABLE game_players (
          game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
          player_id TEXT NOT NULL REFERENCES players(id),
          PRIMARY KEY (game_id, player_id)
        );
        CREATE INDEX game_players_player ON game_players(player_id);
      `);
    }
    if (current < 3) {
      // The phase gets its own column so open rooms can be listed without parsing every game.
      this.db.exec(`
        ALTER TABLE games ADD COLUMN phase TEXT NOT NULL DEFAULT '';
        UPDATE games SET phase = COALESCE(json_extract(state, '$.phase'), '');
        CREATE INDEX games_phase ON games(phase);
      `);
    }
    if (current < 4) {
      this.db.exec(`
        CREATE TABLE game_events (
          game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          at INTEGER NOT NULL,
          type TEXT NOT NULL,
          data TEXT NOT NULL,
          PRIMARY KEY (game_id, seq)
        );
      `);
    }
    if (current < 5) {
      // Null = no expiry yet. Existing players get one the next time they use their token.
      this.db.exec('ALTER TABLE players ADD COLUMN token_expires_at INTEGER');
    }
    if (current < 6) {
      // No foreign keys on purpose: results outlive both the game (cleaned up) and, if need be, the player.
      this.db.exec(`
        CREATE TABLE game_results (
          game_id TEXT NOT NULL,
          player_id TEXT NOT NULL,
          name TEXT NOT NULL,
          place INTEGER NOT NULL,
          players INTEGER NOT NULL,
          points INTEGER NOT NULL,
          finished_at INTEGER NOT NULL,
          PRIMARY KEY (game_id, player_id)
        );
        CREATE INDEX game_results_player ON game_results(player_id);
      `);
    }
    if (current < 7) {
      // Results of games played before this existed were all real games.
      this.db.exec('ALTER TABLE game_results ADD COLUMN sandbox INTEGER NOT NULL DEFAULT 0');
    }
    if (current < 8) {
      this.db.exec('CREATE TABLE IF NOT EXISTS banned_names (name_key TEXT PRIMARY KEY, name TEXT NOT NULL)');
    }
    if (current < 9) {
      this.db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    }
    this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }

  async get(id: string): Promise<GameState | undefined> {
    const row = this.db.prepare('SELECT state FROM games WHERE id = ?').get(id) as { state: string } | undefined;
    return row ? (JSON.parse(row.state) as GameState) : undefined;
  }

  async save(state: GameState, joiningPlayerId?: string, events: EventRecord[] = []): Promise<void> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `INSERT INTO games (id, state, updated_at, finished, phase) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at, finished = excluded.finished, phase = excluded.phase`,
        )
        .run(state.id, JSON.stringify(state), new Date(this.clock()).toISOString(), state.phase === 'finished' ? 1 : 0, state.phase);
      if (joiningPlayerId) {
        this.db.prepare('INSERT OR IGNORE INTO game_players (game_id, player_id) VALUES (?, ?)' /* rejoining after leaving the lobby */).run(state.id, joiningPlayerId);
      }
      if (state.phase === 'finished' && state.placements.length > 0) {
        // Once per game: a second save of a finished game must not count it twice.
        const record = this.db.prepare('INSERT OR IGNORE INTO game_results (game_id, player_id, name, place, players, points, finished_at, sandbox) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
        for (const p of state.placements) record.run(state.id, p.playerId, p.name, p.place, state.placements.length, p.points, this.clock(), state.options.sandbox ? 1 : 0);
      }
      if (events.length > 0) {
        const insert = this.db.prepare('INSERT INTO game_events (game_id, seq, at, type, data) VALUES (?, ?, ?, ?, ?)');
        for (const r of events) insert.run(state.id, r.seq, r.at, r.event.type, JSON.stringify(r.event));
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  async registerPlayer({ id, name, token, tokenExpiresAt }: RegisteredPlayer & { token: string; tokenExpiresAt: number | null }): Promise<'ok' | 'name_taken'> {
    try {
      this.db
        .prepare('INSERT INTO players (id, name, name_key, token_hash, created_at, token_expires_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, name, nameKey(name), hashToken(token), new Date(this.clock()).toISOString(), tokenExpiresAt);
      return 'ok';
    } catch (e) {
      // The UNIQUE constraint on name_key is the source of truth, so two simultaneous registrations cannot both win.
      if (/UNIQUE constraint failed: players\.name_key/.test((e as Error).message)) return 'name_taken';
      throw e;
    }
  }

  async findPlayerByToken(token: string): Promise<AuthenticatedPlayer | undefined> {
    const row = this.db.prepare('SELECT id, name, token_expires_at AS expires FROM players WHERE token_hash = ?').get(hashToken(token)) as
      | { id: string; name: string; expires: number | null }
      | undefined;
    return row ? { id: row.id, name: row.name, tokenExpiresAt: row.expires } : undefined;
  }

  async setTokenExpiry(playerId: string, expiresAt: number | null): Promise<void> {
    this.db.prepare('UPDATE players SET token_expires_at = ? WHERE id = ?').run(expiresAt, playerId);
  }

  async replaceToken(playerId: string, token: string, expiresAt: number | null): Promise<void> {
    this.db.prepare('UPDATE players SET token_hash = ?, token_expires_at = ? WHERE id = ?').run(hashToken(token), expiresAt, playerId);
  }

  /** Totals per player with their rank, best first (the same order as rankEntries), over the results in `scope`. */
  private static standings(scope: LeaderboardScope): string {
    const where = scope === 'all' ? '' : `WHERE sandbox = ${scope === 'sandbox' ? 1 : 0}`;
    return `
    WITH totals AS (
      SELECT player_id, MAX(name) AS name, SUM(points) AS points, COUNT(*) AS games, SUM(place = 1) AS wins
      FROM game_results ${where} GROUP BY player_id
    )
    SELECT RANK() OVER (ORDER BY points DESC, wins DESC, games ASC) AS rank, player_id, name, points, games, wins FROM totals`;
  }

  private entry = (r: { rank: number; player_id: string; name: string; points: number; games: number; wins: number }): LeaderboardEntry => ({
    rank: Number(r.rank), playerId: r.player_id, name: r.name, points: Number(r.points), games: Number(r.games), wins: Number(r.wins),
  });

  async leaderboard(limit: number, offset: number, scope: LeaderboardScope = 'real') {
    const rows = this.db.prepare(`${SqliteGameRepository.standings(scope)} ORDER BY rank, player_id LIMIT ? OFFSET ?`).all(limit, offset) as Parameters<typeof this.entry>[0][];
    const { n } = this.db.prepare(`SELECT COUNT(*) AS n FROM (${SqliteGameRepository.standings(scope)})`).get() as { n: number };
    return { entries: rows.map(this.entry), total: Number(n) };
  }

  async leaderboardEntry(playerId: string, scope: LeaderboardScope = 'real') {
    const row = this.db.prepare(`SELECT * FROM (${SqliteGameRepository.standings(scope)}) WHERE player_id = ?`).get(playerId) as Parameters<typeof this.entry>[0] | undefined;
    return row ? this.entry(row) : undefined;
  }

  async gameIdsInPhase(phase: GamePhase): Promise<string[]> {
    // rowid is insertion order, so this is oldest first
    const rows = this.db.prepare('SELECT id FROM games WHERE phase = ? ORDER BY rowid').all(phase) as { id: string }[];
    return rows.map((r) => r.id);
  }

  async gameIdsInProgress(): Promise<string[]> {
    const rows = this.db.prepare("SELECT id FROM games WHERE phase NOT IN ('lobby', 'finished') ORDER BY rowid").all() as { id: string }[];
    return rows.map((r) => r.id);
  }

  async eventsAfter(gameId: string, afterSeq: number, limit: number): Promise<EventRecord[]> {
    const rows = this.db
      .prepare('SELECT seq, at, data FROM game_events WHERE game_id = ? AND seq > ? ORDER BY seq LIMIT ?')
      .all(gameId, afterSeq, limit) as { seq: number; at: number; data: string }[];
    return rows.map((r) => ({ seq: r.seq, at: r.at, event: JSON.parse(r.data) as GameEvent }));
  }

  async unfinishedGameIds(playerId: string): Promise<string[]> {
    const rows = this.db
      .prepare('SELECT g.id FROM game_players gp JOIN games g ON g.id = gp.game_id WHERE gp.player_id = ? AND g.finished = 0')
      .all(playerId) as { id: string }[];
    return rows.map((r) => r.id);
  }

  async sweep(policy: RetentionPolicy, nowMs: number): Promise<SweepResult> {
    const result: SweepResult = { eventsPruned: 0, finished: [], lobbies: [], idle: [], players: [] };
    // updated_at is an ISO timestamp, which sorts the same as time does.
    const before = (ms: number) => new Date(nowMs - ms).toISOString();
    const ids = (where: string, cutoff: string) => (this.db.prepare(`SELECT id FROM games WHERE ${where} AND updated_at <= ?`).all(cutoff) as { id: string }[]).map((r) => r.id);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (policy.finishedGameMs > 0) result.finished = ids('finished = 1', before(policy.finishedGameMs));
      if (policy.idleLobbyMs > 0) result.lobbies = ids("phase = 'lobby'", before(policy.idleLobbyMs));
      if (policy.idleGameMs > 0) result.idle = ids("finished = 0 AND phase <> 'lobby'", before(policy.idleGameMs));
      const del = this.db.prepare('DELETE FROM games WHERE id = ?'); // cascades to the game's events and seats
      for (const id of [...result.finished, ...result.lobbies, ...result.idle]) del.run(id);
      if (policy.finishedEventsMs > 0) {
        const r = this.db
          .prepare('DELETE FROM game_events WHERE game_id IN (SELECT id FROM games WHERE finished = 1 AND updated_at <= ?)')
          .run(before(policy.finishedEventsMs));
        result.eventsPruned = Number(r.changes);
      }
      if (policy.expiredPlayerMs > 0) {
        // Deleted after the games above, so players whose only seats were in swept games can go too.
        result.players = (
          this.db
            .prepare(
              `SELECT id FROM players WHERE token_expires_at IS NOT NULL AND token_expires_at <= ?
               AND NOT EXISTS (SELECT 1 FROM game_players WHERE player_id = players.id)`,
            )
            .all(nowMs - policy.expiredPlayerMs) as { id: string }[]
        ).map((r) => r.id);
        const delPlayer = this.db.prepare('DELETE FROM players WHERE id = ?');
        for (const id of result.players) delPlayer.run(id);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return result;
  }

  async deleteGame(id: string) {
    return Number(this.db.prepare('DELETE FROM games WHERE id = ?').run(id).changes) > 0; // cascades to the game's events and seats
  }

  async listPlayers() {
    const rows = this.db.prepare('SELECT id, name, created_at FROM players ORDER BY rowid').all() as { id: string; name: string; created_at: string }[];
    return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at }));
  }

  async deletePlayer(id: string) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM game_players WHERE player_id = ?').run(id); // seats have a foreign key to the player
      const removed = Number(this.db.prepare('DELETE FROM players WHERE id = ?').run(id).changes) > 0;
      this.db.exec('COMMIT');
      return removed;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  async clearResults(scope: LeaderboardScope) {
    const where = scope === 'all' ? '' : `WHERE sandbox = ${scope === 'sandbox' ? 1 : 0}`;
    return Number(this.db.prepare(`DELETE FROM game_results ${where}`).run().changes);
  }

  async banName(name: string) {
    this.db.prepare('INSERT OR REPLACE INTO banned_names (name_key, name) VALUES (?, ?)').run(nameKey(name), name);
  }

  async unbanName(name: string) {
    return Number(this.db.prepare('DELETE FROM banned_names WHERE name_key = ?').run(nameKey(name)).changes) > 0;
  }

  async isNameBanned(name: string) {
    return this.db.prepare('SELECT 1 FROM banned_names WHERE name_key = ?').get(nameKey(name)) !== undefined;
  }

  async bannedNames() {
    return (this.db.prepare('SELECT name FROM banned_names ORDER BY rowid').all() as { name: string }[]).map((r) => r.name);
  }

  async gameMode(): Promise<GameMode | undefined> {
    return (this.db.prepare("SELECT value FROM settings WHERE key = 'game_mode'").get() as { value: GameMode } | undefined)?.value;
  }

  async setGameMode(mode: GameMode): Promise<void> {
    this.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('game_mode', ?)").run(mode);
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
