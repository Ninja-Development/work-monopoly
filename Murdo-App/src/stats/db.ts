// Everything the bot learns about the games it plays, for working out a strategy.
// The raw events and the bot's moves are kept, so new statistics can be computed from old games.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { BOARD } from '../bot/board.js';
import type { GameEvent, GameView } from '../bot/types.js';
import { SCHEMA } from './schema.js';

export interface GameStart {
  gameId: string;
  engineUrl: string;
  meId: string;
  /** JSON of the strategy in force when the bot first saw the game. */
  strategy: string;
  practice: boolean;
}

export interface EventRecord {
  seq: number;
  at: number;
  event: GameEvent;
}

export interface MoveRecord {
  action: string;
  reason: string;
  body?: unknown;
}

export interface OpenGame {
  gameId: string;
  lastSeq: number;
  meId: string;
}

type Row = Record<string, SQLInputValue>;

const text = (value: unknown) => (typeof value === 'string' ? value : null);
const num = (value: unknown) => (typeof value === 'number' ? value : null);
const minutes = (from: number | null, to: number | null) =>
  from === null || to === null ? null : Math.round((to - from) / 6000) / 10;

export class StatsDb {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
    const space = this.db.prepare('INSERT OR REPLACE INTO spaces VALUES (?, ?, ?, ?)');
    for (const s of BOARD) space.run(s.index, s.name, s.group ?? null, s.price ?? null);
  }

  close(): void {
    this.db.close();
  }

  beginGame(game: GameStart): void {
    this.run(
      `INSERT OR IGNORE INTO games (game_id, engine_url, kind, my_id, strategy, first_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      game.gameId, game.engineUrl, game.practice ? 'practice' : 'tournament', game.meId, game.strategy, Date.now(),
    );
    // A game left while still in the lobby and joined again is in play once more.
    this.run(`UPDATE games SET status = 'playing' WHERE game_id = ? AND status = 'gone'`, game.gameId);
  }

  addEvents(gameId: string, records: EventRecord[]): void {
    const insert = this.db.prepare('INSERT OR IGNORE INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    this.transaction(() => {
      for (const { seq, at, event: e } of records) {
        const trade = (e.trade ?? {}) as { fromId?: unknown; toId?: unknown };
        insert.run(
          gameId, seq, at, e.type,
          text(e.playerId) ?? text(e.fromId) ?? text(e.debtorId) ?? text(trade.fromId) ?? text(e.byPlayerId) ?? text(e.winnerId),
          text(e.toId) ?? text(e.creditorId) ?? text(trade.toId),
          num(e.spaceIndex), num(e.amount) ?? num(e.price) ?? num(e.cost) ?? num(e.refund),
          JSON.stringify(e),
        );
      }
    });
  }

  addMove(view: GameView, meId: string, move: MoveRecord): void {
    const me = view.state.players.find((p) => p.id === meId);
    this.run(
      'INSERT INTO moves (game_id, at, seq, action, reason, body, cash) VALUES (?, ?, ?, ?, ?, ?, ?)',
      view.state.id, Date.now(), view.state.eventSeq, move.action, move.reason,
      move.body === undefined ? null : JSON.stringify(move.body), me?.cash ?? null,
    );
  }

  /** Where every player stands now. Taken at the end of each of the bot's turns, to chart how games go. */
  snapshot(view: GameView): void {
    const { state } = view;
    for (const player of state.players) {
      const owned = state.properties.filter((p) => p.ownerId === player.id);
      const netWorth = owned.reduce((sum, p) => {
        const space = BOARD[p.spaceIndex];
        return sum + (space?.price ?? 0) * (p.mortgaged ? 0.5 : 1) + p.buildings * (space?.houseCost ?? 0);
      }, player.cash);
      this.run(
        'INSERT OR IGNORE INTO snapshots VALUES (?, ?, ?, ?, ?, ?, ?)',
        state.id, state.eventSeq, player.id, player.cash, owned.length,
        owned.reduce((sum, p) => sum + p.buildings, 0), Math.round(netWorth),
      );
    }
  }

  /** Recomputes the game's summary from its latest state and stored events. Safe to call repeatedly. */
  update(view: GameView): void {
    const { state } = view;
    const id = state.id;
    const game = this.one('SELECT my_id FROM games WHERE game_id = ?', id);
    if (!game) return;
    const meId = game.my_id as string;
    const started = this.eventTime(id, `type = 'game_started'`);
    const ended = this.eventTime(id, `type IN ('game_over', 'game_aborted')`);
    const count = state.players.length;

    this.transaction(() => {
      for (const player of state.players) {
        // Out before the end fixes the place: it is decided by how many were still in.
        const out = state.eliminated?.indexOf(player.id) ?? -1;
        const placing = state.placements?.find((p) => p.playerId === player.id);
        const place = placing?.place ?? (out >= 0 ? count - out : null);
        const points = placing?.points ?? (place === null ? null : place === count ? 0 : Math.max(0, 5 - place));
        const owned = state.properties.filter((p) => p.ownerId === player.id);
        const turnOrder = this.one(
          `SELECT COUNT(*) + 1 AS n FROM (SELECT player_id, MIN(seq) AS first FROM events
             WHERE game_id = ? AND type = 'dice_rolled' GROUP BY player_id)
           WHERE first < (SELECT MIN(seq) FROM events WHERE game_id = ? AND type = 'dice_rolled' AND player_id = ?)`,
          id, id, player.id,
        );
        const rolled = this.one(`SELECT 1 AS x FROM events WHERE game_id = ? AND type = 'dice_rolled' AND player_id = ?`, id, player.id);
        const outAt = this.eventTime(id, `type IN ('player_bankrupt', 'player_left') AND player_id = ?`, player.id);
        this.run(
          `INSERT INTO players (game_id, player_id, name, piece, is_me, is_engine_bot, turn_order, place, points,
             final_cash, final_properties, final_buildings, minutes_survived)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (game_id, player_id) DO UPDATE SET turn_order = excluded.turn_order, place = excluded.place,
             points = excluded.points, final_cash = excluded.final_cash, final_properties = excluded.final_properties,
             final_buildings = excluded.final_buildings, minutes_survived = excluded.minutes_survived`,
          id, player.id, player.name, player.token, Number(player.id === meId), Number(player.bot),
          rolled ? (turnOrder?.n ?? null) : null, place, points, player.cash, owned.length,
          owned.reduce((sum, p) => sum + p.buildings, 0), minutes(started, outAt ?? ended),
        );
      }

      const status = state.phase !== 'finished' ? 'playing' : state.winnerId ? 'finished' : 'aborted';
      this.run(
        `UPDATE games SET status = CASE WHEN status = 'gone' AND ? = 'playing' THEN status ELSE ? END,
           player_count = ?, winner_id = ?, started_at = ?, ended_at = ?, duration_minutes = ?,
           turns = (SELECT COUNT(*) FROM events WHERE game_id = ? AND type = 'turn_ended'),
           last_seq = (SELECT COALESCE(MAX(seq), 0) FROM events WHERE game_id = ?)
         WHERE game_id = ?`,
        status, status, count, state.winnerId ?? null, started, ended, minutes(started, ended), id, id, id,
      );
    });
  }

  beginBatch(setting: string, opponents: number, games: number): number {
    const sql = 'INSERT INTO batches (created_at, setting, opponents, games_per_value) VALUES (?, ?, ?, ?)';
    return Number(this.db.prepare(sql).run(Date.now(), setting, opponents, games).lastInsertRowid);
  }

  addBatchGame(batchId: number, gameId: string, value: string, completed: boolean): void {
    this.run('INSERT OR IGNORE INTO batch_games VALUES (?, ?, ?, ?)', batchId, gameId, value, Number(completed));
  }

  markLeft(gameId: string): void {
    this.run('UPDATE games SET left_game = 1 WHERE game_id = ?', gameId);
  }

  /** The engine no longer has the game, so nothing more will be learned about it. */
  markGone(gameId: string): void {
    this.run(`UPDATE games SET status = 'gone' WHERE game_id = ? AND status = 'playing'`, gameId);
  }

  /** Leaving a lobby costs nothing and is not a game played. */
  forget(gameId: string): void {
    for (const table of ['games', 'players', 'events', 'moves', 'snapshots']) {
      this.run(`DELETE FROM ${table} WHERE game_id = ?`, gameId);
    }
  }

  /** Games not yet seen to their end, for example because the bot went bankrupt while others played on. */
  openGames(engineUrl: string): OpenGame[] {
    return this.all(
      `SELECT game_id AS gameId, last_seq AS lastSeq, my_id AS meId FROM games
       WHERE status = 'playing' AND engine_url = ?`,
      engineUrl,
    ) as unknown as OpenGame[];
  }

  private eventTime(gameId: string, where: string, ...params: SQLInputValue[]): number | null {
    // The latest match, so that a restarted game is timed from its restart.
    const row = this.one(`SELECT at FROM events WHERE game_id = ? AND ${where} ORDER BY seq DESC LIMIT 1`, gameId, ...params);
    return (row?.at as number | undefined) ?? null;
  }

  run(sql: string, ...params: SQLInputValue[]): void {
    this.db.prepare(sql).run(...params);
  }

  one(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.db.prepare(sql).get(...params) as Row | undefined;
  }

  all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[];
  }

  private transaction(work: () => void): void {
    this.db.exec('BEGIN');
    try {
      work();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
