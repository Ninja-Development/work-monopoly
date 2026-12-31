import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/api/server.js';
import { SqliteGameRepository } from '../../src/store/sqliteGameRepository.js';
import { InMemoryGameRepository } from '../../src/store/gameRepository.js';

async function player(app: ReturnType<typeof buildApp>, name: string) {
  const { token } = (await app.inject({ method: 'POST', url: '/api/v1/register', payload: { name } })).json() as { token: string };
  const headers = { authorization: `Bearer ${token}` };
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url: `/api/v1${url}`, headers, payload });
  return { post };
}

describe('in sandbox mode', () => {
  it('refuses a room with sandbox left out or false, and quick-join', async () => {
    const app = buildApp({ gameMode: 'sandbox' });
    const ann = await player(app, 'Ann');
    for (const res of [await ann.post('/games', {}), await ann.post('/games', { sandbox: false }), await ann.post('/rooms/quick-join', { piece: 'dog' })]) {
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('SANDBOX_ONLY');
      expect(res.json().error.message).toMatch(/sandbox/);
    }
  });

  it('allows a sandbox room to be made and joined, and quick-join then returns that game', async () => {
    const app = buildApp({ gameMode: 'sandbox' });
    const ann = await player(app, 'Ann');
    const made = await ann.post('/games', { sandbox: true, botDelayMs: 10_000 });
    expect(made.statusCode).toBe(201);
    expect((await ann.post(`/games/${made.json().state.id}/players`, { piece: 'dog' })).statusCode).toBeLessThan(300);
    expect((await ann.post('/rooms/quick-join', { piece: 'dog' })).json().rejoined).toBe(true);
    await app.close();
  });

  it('takes no new players into a tournament room made before the switch', async () => {
    const repo = new InMemoryGameRepository();
    const open = buildApp({ repo });
    const id = (await (await player(open, 'Ann')).post('/games', {})).json().state.id as string;
    const closed = buildApp({ repo, gameMode: 'sandbox' });
    const res = await (await player(closed, 'Bob')).post(`/games/${id}/players`, { piece: 'car' });
    expect(res.json().error.code).toBe('SANDBOX_ONLY');
  });
});

describe('in tournament mode', () => {
  it('refuses sandbox rooms, and allows tournament games and quick-join', async () => {
    const app = buildApp({ gameMode: 'tournament' });
    const ann = await player(app, 'Ann');
    const refused = await ann.post('/games', { sandbox: true });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe('TOURNAMENT_ONLY');
    expect((await ann.post('/games', {})).statusCode).toBe(201);
    expect((await ann.post('/rooms/quick-join', { piece: 'dog' })).statusCode).toBe(201);
    await app.close();
  });
});

describe('the organiser switching mode', () => {
  it('takes effect at once, outlasts a restart, and needs the admin password', async () => {
    const repo = new InMemoryGameRepository();
    const app = buildApp({ repo, gameMode: 'sandbox', adminPassword: 'secret' });
    const ann = await player(app, 'Ann');
    expect((await app.inject({ method: 'POST', url: '/api/v1/admin/game-mode', payload: { mode: 'tournament' } })).statusCode).toBe(401);
    const { token } = (await app.inject({ method: 'POST', url: '/api/v1/admin/login', payload: { password: 'secret' } })).json();
    const admin = (payload: object) => app.inject({ method: 'POST', url: '/api/v1/admin/game-mode', headers: { authorization: `Bearer ${token}` }, payload });
    expect((await admin({ mode: 'any' })).statusCode).toBe(400);
    expect((await admin({ mode: 'tournament' })).json()).toEqual({ mode: 'tournament' });
    expect((await ann.post('/games', { sandbox: true })).json().error.code).toBe('TOURNAMENT_ONLY');
    const restarted = buildApp({ repo, gameMode: 'sandbox' });
    expect((await (await player(restarted, 'Bob')).post('/games', {})).statusCode).toBe(201);
  });
});

describe('a database from before the game mode switch', () => {
  it('is upgraded, so the mode can be read and saved', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mode-'));
    const file = join(dir, 'old.db');
    await new SqliteGameRepository(file).close();
    const old = new DatabaseSync(file);
    old.exec('DROP TABLE settings; PRAGMA user_version = 8');
    old.close();
    const repo = new SqliteGameRepository(file);
    expect(await repo.gameMode()).toBeUndefined();
    await repo.setGameMode('tournament');
    expect(await repo.gameMode()).toBe('tournament');
    await repo.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
