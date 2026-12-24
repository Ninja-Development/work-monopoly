import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { seededRandom } from '../../src/engine/index.js';
import { buildApp } from '../../src/api/server.js';
import { InMemoryGameRepository, type GameRepository } from '../../src/store/gameRepository.js';
import { SqliteGameRepository } from '../../src/store/sqliteGameRepository.js';
import { startedGameN } from '../helpers.js';
import { FAST, joinAs, newGame, viewGame } from '../api/helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'monopoly-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const backends: [string, () => GameRepository][] = [
  ['in-memory', () => new InMemoryGameRepository()],
  ['sqlite (:memory:)', () => new SqliteGameRepository(':memory:')],
];

describe.each(backends)('GameRepository contract: %s', (_name, make) => {
  it('returns undefined for an unknown game or token', async () => {
    const repo = make();
    expect(await repo.get('nope')).toBeUndefined();
    expect(await repo.findPlayerByToken('nope')).toBeUndefined();
  });

  it('round-trips a full game state exactly, and overwrites on save', async () => {
    const repo = make();
    const { state } = startedGameN(3, {}, seededRandom(5));
    await repo.save(state);
    expect(await repo.get(state.id)).toEqual(state);
    const moved = { ...state, freeParkingPot: 123 };
    await repo.save(moved);
    expect((await repo.get(state.id))!.freeParkingPot).toBe(123);
  });

  it('registers players with unique names and finds them by secret token', async () => {
    const repo = make();
    expect(await repo.registerPlayer({ id: 'p1', name: 'Ann', token: 'secret', tokenExpiresAt: null })).toBe('ok');
    expect(await repo.registerPlayer({ id: 'p2', name: ' ann ', token: 'other', tokenExpiresAt: null })).toBe('name_taken');
    expect(await repo.findPlayerByToken('secret')).toEqual({ id: 'p1', name: 'Ann', tokenExpiresAt: null });
    expect(await repo.findPlayerByToken('Secret')).toBeUndefined();
    expect(await repo.findPlayerByToken('other')).toBeUndefined(); // the rejected registration stored nothing
  });

  it('moves a token expiry, and replaces a token so only the new one works', async () => {
    const repo = make();
    await repo.registerPlayer({ id: 'p1', name: 'Ann', token: 'old', tokenExpiresAt: 100 });
    await repo.setTokenExpiry('p1', 500);
    expect((await repo.findPlayerByToken('old'))?.tokenExpiresAt).toBe(500);
    await repo.setTokenExpiry('p1', null);
    expect((await repo.findPlayerByToken('old'))?.tokenExpiresAt).toBeNull();

    await repo.replaceToken('p1', 'new', 900);
    expect(await repo.findPlayerByToken('old')).toBeUndefined();
    expect(await repo.findPlayerByToken('new')).toEqual({ id: 'p1', name: 'Ann', tokenExpiresAt: 900 });
  });

  it('lists the unfinished games a player has joined', async () => {
    const repo = make();
    await repo.registerPlayer({ id: 'p1', name: 'Ann', token: 't', tokenExpiresAt: null });
    const a = startedGameN(2).state;
    const b = { ...startedGameN(2).state, id: 'game-b' };
    await repo.save(a, 'p1');
    await repo.save(b, 'p1');
    expect((await repo.unfinishedGameIds('p1')).sort()).toEqual([a.id, 'game-b'].sort());
    await repo.save({ ...a, phase: 'finished' });
    expect(await repo.unfinishedGameIds('p1')).toEqual(['game-b']);
    expect(await repo.unfinishedGameIds('nobody')).toEqual([]);
  });
});

describe('SqliteGameRepository', () => {
  it('does not store tokens in clear text', async () => {
    const path = join(dir, 'hash.db');
    const repo = new SqliteGameRepository(path);
    await repo.registerPlayer({ id: 'p1', name: 'Ann', token: 'plain-token-value', tokenExpiresAt: null });
    await repo.close();
    const { DatabaseSync } = await import('node:sqlite');
    const raw = new DatabaseSync(path);
    const rows = raw.prepare('SELECT token_hash FROM players').all() as { token_hash: string }[];
    raw.close();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).not.toContain('plain-token-value');
  });

  it('rolls back the whole save when the seat cannot be stored', async () => {
    const repo = new SqliteGameRepository(':memory:');
    await repo.registerPlayer({ id: 'p1', name: 'Ann', token: 't', tokenExpiresAt: null });
    const { state } = startedGameN(2);
    await repo.save(state, 'p1');
    await repo.save(state, 'p1'); // saving a seat twice is harmless (rejoining after leaving a lobby)
    const changed = { ...state, freeParkingPot: 999 };
    await expect(repo.save(changed, 'unregistered')).rejects.toThrow(); // unknown player: the foreign key refuses
    expect((await repo.get(state.id))!.freeParkingPot).toBe(0); // the game update was rolled back with it
    await expect(repo.save({ ...state, id: 'g2' }, 'unregistered')).rejects.toThrow();
    expect(await repo.get('g2')).toBeUndefined();
    await repo.save({ ...state, freeParkingPot: 5 }); // the connection is still usable after a rollback
    expect((await repo.get(state.id))!.freeParkingPot).toBe(5);
  });

  it('upgrades a v1 database in place, keeping its games', async () => {
    const path = join(dir, 'v1.db');
    const { DatabaseSync } = await import('node:sqlite');
    const { state } = startedGameN(2);
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE games (id TEXT PRIMARY KEY, state TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE player_tokens (token_hash TEXT PRIMARY KEY, game_id TEXT NOT NULL, player_id TEXT NOT NULL);
      PRAGMA user_version = 1`);
    old.prepare('INSERT INTO games VALUES (?, ?, ?)').run('done', JSON.stringify({ ...state, id: 'done', phase: 'finished' }), 'now');
    old.prepare('INSERT INTO games VALUES (?, ?, ?)').run('live', JSON.stringify({ ...state, id: 'live' }), 'now');
    old.close();

    const repo = new SqliteGameRepository(path);
    expect((await repo.get('live'))!.id).toBe('live');
    await repo.registerPlayer({ id: 'p1', name: 'Ann', token: 't', tokenExpiresAt: null });
    await repo.save((await repo.get('live'))!, 'p1');
    await repo.save((await repo.get('done'))!, 'p1');
    expect(await repo.unfinishedGameIds('p1')).toEqual(['live']); // the finished flag was back-filled from the stored phase
    await repo.close();
  });

  it('upgrades a v4 database, leaving existing players without an expiry', async () => {
    const path = join(dir, 'v4.db');
    const { DatabaseSync } = await import('node:sqlite');
    const first = new SqliteGameRepository(path);
    await first.registerPlayer({ id: 'p1', name: 'Ann', token: 'secret', tokenExpiresAt: null });
    await first.close();
    const raw = new DatabaseSync(path);
    raw.exec('ALTER TABLE players DROP COLUMN token_expires_at; DROP TABLE game_results; PRAGMA user_version = 4');
    raw.close();

    const repo = new SqliteGameRepository(path);
    expect(await repo.findPlayerByToken('secret')).toEqual({ id: 'p1', name: 'Ann', tokenExpiresAt: null });
    await repo.setTokenExpiry('p1', 42);
    expect((await repo.findPlayerByToken('secret'))?.tokenExpiresAt).toBe(42);
    await repo.close();
  });

  it('refuses a database written by a newer schema', async () => {
    const path = join(dir, 'future.db');
    const { DatabaseSync } = await import('node:sqlite');
    const raw = new DatabaseSync(path);
    raw.exec('PRAGMA user_version = 99');
    raw.close();
    expect(() => new SqliteGameRepository(path)).toThrowError(/newer/);
  });

  it('creates missing parent directories for the database file', async () => {
    const repo = new SqliteGameRepository(join(dir, 'nested', 'deeper', 'g.db'));
    await repo.close();
  });
});

describe('a server restart', () => {
  it('keeps registrations, games and rosters, and the game carries on', async () => {
    const path = join(dir, 'restart.db');
    const first = buildApp({ repo: new SqliteGameRepository(path), random: seededRandom(3) });
    const gameId = (await newGame(first, FAST)).state.id as string;
    const ann = await joinAs(first, gameId, 'Ann', 'dog');
    await joinAs(first, gameId, 'Bob', 'car');
    await first.inject({ method: 'POST', url: `/api/v1/games/${gameId}/actions/roll`, headers: ann.headers });
    const before = await viewGame(first, gameId, ann);
    await first.close();

    // A brand-new app and repository over the same file: nothing is held in memory.
    const second = buildApp({ repo: new SqliteGameRepository(path), random: seededRandom(4) });
    expect(await viewGame(second, gameId, ann)).toEqual(before);
    expect((await second.inject({ url: '/api/v1/me', headers: ann.headers })).json()).toEqual({ playerId: ann.playerId, name: 'Ann', tokenExpiresAt: null, activeGameId: gameId });

    // Ann's token still works and her seat still counts; the name stays taken; forged tokens fail.
    const next = before.availableActions[ann.playerId].includes('buy_property') ? 'decline-property' : 'end-turn';
    expect((await second.inject({ method: 'POST', url: `/api/v1/games/${gameId}/actions/${next}`, headers: ann.headers })).statusCode).toBe(200);
    expect((await second.inject({ method: 'POST', url: '/api/v1/register', payload: { name: 'ann' } })).statusCode).toBe(409);
    const other = (await newGame(second)).state.id;
    expect((await second.inject({ method: 'POST', url: `/api/v1/games/${other}/players`, headers: ann.headers, payload: { piece: 'hat' } })).statusCode).toBe(409);
    const bad = await second.inject({ method: 'POST', url: `/api/v1/games/${gameId}/actions/end-turn`, headers: { authorization: 'Bearer forged' } });
    expect(bad.statusCode).toBe(401);
    await second.close();
  });
});
