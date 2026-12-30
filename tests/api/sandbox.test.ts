import { describe, expect, it } from 'vitest';
import { registerPlayer, world, type Registered } from './helpers.js';

type W = ReturnType<typeof world>;
const create = (w: W, who: Registered, payload: object) => w.app.inject({ method: 'POST', url: '/api/v1/games', headers: who.headers, payload });
const board = async (w: W, who: Registered, query = '') => (await w.app.inject({ url: `/api/v1/leaderboard${query}`, headers: who.headers })).json();

describe('the sandbox option', () => {
  it('is off by default: a game is a real tournament game with no bots', async () => {
    const w = world();
    const host = await registerPlayer(w.app);
    const body = (await create(w, host, {})).json();
    expect(body.state.options).toMatchObject({ sandbox: false, bots: 0 });
  });

  it('makes a sandbox room, which by default wants a bot in every seat but the creator\'s', async () => {
    const w = world();
    const host = await registerPlayer(w.app);
    expect((await create(w, host, { sandbox: true })).json().state.options).toMatchObject({ sandbox: true, bots: 3 });
    expect((await create(w, host, { sandbox: true, maxPlayers: 2 })).json().state.options).toMatchObject({ sandbox: true, bots: 1 });
  });

  it('takes the number of bots', async () => {
    const w = world();
    const host = await registerPlayer(w.app);
    expect((await create(w, host, { sandbox: true, bots: 2 })).json().state.options).toMatchObject({ sandbox: true, bots: 2 });
  });

  it('refuses bots in a real game', async () => {
    const w = world();
    const host = await registerPlayer(w.app);
    for (const payload of [{ bots: 2 }, { sandbox: false, bots: 1 }]) {
      const res = await create(w, host, payload);
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_ERROR');
      expect(res.json().error.message).toMatch(/sandbox/);
    }
  });

  it('refuses more bots than there are seats left for them', async () => {
    const w = world();
    const host = await registerPlayer(w.app);
    expect((await create(w, host, { sandbox: true, bots: 4 })).statusCode).toBe(400); // 4 seats, one is yours
    expect((await create(w, host, { sandbox: true, maxPlayers: 2, bots: 2 })).statusCode).toBe(400);
    expect((await create(w, host, { sandbox: true, bots: 0 })).statusCode).toBe(400);
    expect((await create(w, host, { sandbox: true, maxPlayers: 4, bots: 3 })).statusCode).toBe(201);
  });

  it('is listed and watchable like any room, but quick-join never matches a stranger into it', async () => {
    const w = world();
    const host = await registerPlayer(w.app);
    const sandbox = (await create(w, host, { sandbox: true, bots: 1 })).json().state.id as string; // 2 of 4 seats, so it stays open
    await w.join(sandbox, host, 'dog');
    const other = await registerPlayer(w.app);
    const rooms = (await w.app.inject({ url: '/api/v1/rooms', headers: other.headers })).json().rooms;
    expect(rooms.map((r: { id: string; sandbox: boolean }) => [r.id, r.sandbox])).toEqual([[sandbox, true]]);
    expect((await w.app.inject({ url: `/api/v1/games/${sandbox}`, headers: other.headers })).statusCode).toBe(200);
    const quick = (await w.app.inject({ method: 'POST', url: '/api/v1/rooms/quick-join', headers: other.headers, payload: { piece: 'car' } })).json();
    expect(quick.roomCreated).toBe(true);
    expect(quick.state.id).not.toBe(sandbox);
    expect(quick.state.options.sandbox).toBe(false);
  });
});

describe('the leaderboard scope', () => {
  // How sandbox results are scored and kept apart is tested with real games against bots in sandboxBots.test.ts,
  // and per repository in tests/store/leaderboard.test.ts.
  it('refuses a scope that does not exist', async () => {
    const w = world();
    const who = await registerPlayer(w.app);
    expect((await w.app.inject({ url: '/api/v1/leaderboard?scope=bots', headers: who.headers })).statusCode).toBe(400);
  });
});
