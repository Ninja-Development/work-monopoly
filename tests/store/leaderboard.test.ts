import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { seededRandom, type GameState, type Placement } from '../../src/engine/index.js';
import { InMemoryGameRepository, type GameRepository } from '../../src/store/gameRepository.js';
import { rankEntries } from '../../src/store/leaderboard.js';
import { DEFAULT_RETENTION } from '../../src/store/retention.js';
import { SqliteGameRepository } from '../../src/store/sqliteGameRepository.js';
import { startedGameN } from '../helpers.js';

const DAY = 86_400_000;
const T0 = 1_000_000_000_000;

const backends: [string, (clock: () => number) => GameRepository][] = [
  ['in-memory', (clock) => new InMemoryGameRepository(clock)],
  ['sqlite (:memory:)', (clock) => new SqliteGameRepository(':memory:', clock)],
];

/** A finished game in which `order` finished 1st, 2nd, ... (names are the ids). */
function finished(id: string, order: string[]): GameState {
  const placements: Placement[] = order.map((playerId, i) => ({ playerId, name: playerId.toUpperCase(), place: i + 1, points: i + 1 === order.length ? 0 : [4, 3, 2][i]! }));
  return { ...startedGameN(2, {}, seededRandom(1)).state, id, phase: 'finished', winnerId: order[0]!, placements };
}

describe.each(backends)('leaderboard: %s', (_name, make) => {
  it('is empty until a game finishes, and an unfinished game scores nothing', async () => {
    const repo = make(() => T0);
    expect(await repo.leaderboard(10, 0)).toEqual({ entries: [], total: 0 });
    await repo.save({ ...finished('g', ['a', 'b']), phase: 'awaiting_roll', placements: [] });
    expect((await repo.leaderboard(10, 0)).total).toBe(0);
    expect(await repo.leaderboardEntry('a')).toBeUndefined();
  });

  it('scores a finished game: 4, 3, 2 and 0 for last', async () => {
    const repo = make(() => T0);
    await repo.save(finished('g', ['a', 'b', 'c', 'd']));
    const { entries, total } = await repo.leaderboard(10, 0);
    expect(total).toBe(4);
    expect(entries.map((e) => [e.rank, e.playerId, e.name, e.points, e.games, e.wins])).toEqual([
      [1, 'a', 'A', 4, 1, 1],
      [2, 'b', 'B', 3, 1, 0],
      [3, 'c', 'C', 2, 1, 0],
      [4, 'd', 'D', 0, 1, 0],
    ]);
  });

  it('counts a game once however often its final state is saved', async () => {
    const repo = make(() => T0);
    await repo.save(finished('g', ['a', 'b']));
    await repo.save(finished('g', ['a', 'b']));
    await repo.save(finished('g', ['b', 'a'])); // even a different second opinion changes nothing
    expect((await repo.leaderboardEntry('a'))).toMatchObject({ points: 4, games: 1, wins: 1 });
    expect((await repo.leaderboardEntry('b'))).toMatchObject({ points: 0, games: 1, wins: 0 });
  });

  it('adds up across games, with one row per player id', async () => {
    const repo = make(() => T0);
    await repo.save(finished('g1', ['a', 'b', 'c']));
    await repo.save(finished('g2', ['b', 'a']));
    await repo.save(finished('g3', ['b', 'c', 'a']));
    const { entries, total } = await repo.leaderboard(10, 0);
    expect(total).toBe(3);
    expect(entries.map((e) => e.playerId)).toEqual(['b', 'a', 'c']);
    expect(entries.find((e) => e.playerId === 'b')).toEqual({ rank: 1, playerId: 'b', name: 'B', points: 3 + 4 + 4, games: 3, wins: 2 });
    expect(entries.find((e) => e.playerId === 'a')).toMatchObject({ points: 4 + 0 + 0, games: 3, wins: 1 });
    expect(entries.find((e) => e.playerId === 'c')).toMatchObject({ points: 0 + 3, games: 2 });
  });

  it('breaks ties on wins, then on fewer games, and gives level players the same rank', async () => {
    const repo = make(() => T0);
    // All three finish on 4 points and 1 win; x needed 1 game, y 2 and z 3, so fewer games ranks higher.
    await repo.save(finished('g1', ['x', 'z']));
    await repo.save(finished('g2', ['y', 'z']));
    await repo.save(finished('g3', ['z', 'y']));
    const rows = (await repo.leaderboard(10, 0)).entries;
    expect(rows.map((e) => [e.playerId, e.rank])).toEqual([['x', 1], ['y', 2], ['z', 3]]);

    const level = make(() => T0);
    await level.save(finished('h1', ['p', 'q']));
    await level.save(finished('h2', ['q', 'p']));
    const tied = (await level.leaderboard(10, 0)).entries;
    expect(tied.map((e) => [e.playerId, e.rank])).toEqual([['p', 1], ['q', 1]]); // identical records share rank 1
  });

  it('pages, and finds one player wherever they rank', async () => {
    const repo = make(() => T0);
    await repo.save(finished('g', ['a', 'b', 'c', 'd']));
    expect((await repo.leaderboard(2, 0)).entries.map((e) => e.playerId)).toEqual(['a', 'b']);
    const second = await repo.leaderboard(2, 2);
    expect(second.entries.map((e) => e.playerId)).toEqual(['c', 'd']);
    expect(second.total).toBe(4);
    expect((await repo.leaderboard(2, 10)).entries).toEqual([]);
    expect(await repo.leaderboardEntry('d')).toMatchObject({ rank: 4, points: 0 });
  });

  it('keeps the scores when the finished game itself is cleaned up', async () => {
    let now = T0;
    const repo = make(() => now);
    await repo.registerPlayer({ id: 'a', name: 'A', token: 'ta', tokenExpiresAt: null });
    await repo.save(finished('g', ['a', 'b']));
    now += 365 * DAY;
    const swept = await repo.sweep(DEFAULT_RETENTION, now);
    expect(swept.finished).toEqual(['g']);
    expect(await repo.get('g')).toBeUndefined();
    expect(await repo.leaderboardEntry('a')).toMatchObject({ points: 4, games: 1, wins: 1 });
  });

  it('keeps the scores of a player whose registration was deleted, and does not mix them up with a new one with the same name', async () => {
    let now = T0;
    const repo = make(() => now);
    await repo.registerPlayer({ id: 'old', name: 'Ann', token: 't1', tokenExpiresAt: now + DAY });
    await repo.save(finished('g', ['old', 'b']));
    now += 100 * DAY;
    expect((await repo.sweep(DEFAULT_RETENTION, now)).players).toContain('old');
    await repo.registerPlayer({ id: 'new', name: 'Ann', token: 't2', tokenExpiresAt: null });
    await repo.save(finished('g2', ['new', 'b']));
    const ids = (await repo.leaderboard(10, 0)).entries.map((e) => e.playerId).sort();
    expect(ids).toEqual(['b', 'new', 'old']);
  });
});

describe('ranking rows', () => {
  it('orders by points, then wins, then fewer games, then id', () => {
    const row = (playerId: string, points: number, wins: number, games: number) => ({ playerId, name: playerId, points, wins, games });
    const ranked = rankEntries([row('d', 5, 1, 2), row('c', 5, 1, 1), row('b', 9, 0, 9), row('a', 5, 2, 9), row('e', 5, 1, 2)]);
    expect(ranked.map((r) => [r.playerId, r.rank])).toEqual([['b', 1], ['a', 2], ['c', 3], ['d', 4], ['e', 4]]);
  });
});

describe('leaderboard on disk', () => {
  it('keeps adding up across restarts of the server', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-'));
    const path = join(dir, 'm.db');
    try {
      const first = new SqliteGameRepository(path);
      await first.save(finished('g1', ['a', 'b', 'c']));
      await first.close();
      const second = new SqliteGameRepository(path);
      await second.save(finished('g2', ['b', 'a', 'c']));
      await second.close();
      const third = new SqliteGameRepository(path);
      const { entries, total } = await third.leaderboard(10, 0);
      expect(total).toBe(3);
      expect(entries.map((e) => [e.name, e.points, e.games, e.wins])).toEqual([['A', 7, 2, 1], ['B', 7, 2, 1], ['C', 0, 2, 0]]);
      await third.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.each(backends)('leaderboard scope: %s', (_name, make) => {
  const sandboxGame = (id: string, order: string[]): GameState => {
    const g = finished(id, order);
    return { ...g, options: { ...g.options, sandbox: true, bots: 1 } };
  };

  it('counts real games and sandbox games apart', async () => {
    const repo = make(() => T0);
    await repo.save(finished('real', ['a', 'b']));
    await repo.save(sandboxGame('practice', ['b', 'a']));
    expect((await repo.leaderboard(10, 0)).entries.map((e) => [e.name, e.points])).toEqual([['A', 4], ['B', 0]]);
    expect((await repo.leaderboard(10, 0, 'real')).total).toBe(2);
    expect((await repo.leaderboard(10, 0, 'sandbox')).entries.map((e) => [e.name, e.points])).toEqual([['B', 4], ['A', 0]]);
    expect((await repo.leaderboard(10, 0, 'all')).entries.map((e) => [e.name, e.points])).toEqual([['A', 4], ['B', 4]]);
    expect(await repo.leaderboardEntry('b', 'sandbox')).toMatchObject({ points: 4, rank: 1 });
    expect(await repo.leaderboardEntry('b')).toMatchObject({ points: 0 });
  });

  it('has no real row for a player who has only played sandbox games', async () => {
    const repo = make(() => T0);
    await repo.save(sandboxGame('practice', ['a', 'b']));
    expect(await repo.leaderboardEntry('a')).toBeUndefined();
    expect((await repo.leaderboard(10, 0)).total).toBe(0);
  });
});

describe('upgrading an older database', () => {
  it('treats results recorded before the sandbox option existed as real games', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-up-'));
    const path = join(dir, 'm.db');
    try {
      const old = new SqliteGameRepository(path);
      await old.save(finished('g', ['a', 'b']));
      await old.close();
      const raw = new DatabaseSync(path);
      raw.exec('ALTER TABLE game_results DROP COLUMN sandbox; PRAGMA user_version = 6;'); // what a v6 file looks like
      raw.close();
      const upgraded = new SqliteGameRepository(path);
      expect((await upgraded.leaderboard(10, 0)).entries.map((e) => [e.name, e.points])).toEqual([['A', 4], ['B', 0]]);
      expect((await upgraded.leaderboard(10, 0, 'sandbox')).total).toBe(0);
      await upgraded.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
