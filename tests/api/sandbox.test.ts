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
    const sandbox = (await create(w, host, { sandbox: true })).json().state.id as string;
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

describe('sandbox results', () => {
  /** A finished 3-seat game: the first two players leave, so the third wins. */
  async function played(w: W, options: object, names: string[]) {
    const id = (await create(w, await registerPlayer(w.app), { maxPlayers: 3, turnSeconds: 0, debtSeconds: 0, ...options })).json().state.id as string;
    const players: Registered[] = [];
    for (const name of names) {
      const p = await registerPlayer(w.app, name);
      await w.join(id, p, ['dog', 'car', 'hat'][players.length]);
      players.push(p);
    }
    for (const p of players.slice(0, 2)) {
      const ask = await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave`, headers: p.headers });
      await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave/confirm`, headers: p.headers, payload: { confirmationCode: ask.json().confirmationCode } });
    }
    return players;
  }

  it('stay off the main leaderboard, and show under scope=sandbox', async () => {
    const w = world();
    const [, , winner] = await played(w, { sandbox: true }, ['Sa', 'Sb', 'Sc']);
    expect((await board(w, winner!)).total).toBe(0);
    expect((await board(w, winner!, '?scope=real')).total).toBe(0);
    const sandbox = await board(w, winner!, '?scope=sandbox');
    expect(sandbox.entries.map((e: { name: string; points: number }) => [e.name, e.points])).toEqual([['Sc', 4], ['Sb', 3], ['Sa', 0]]);
    expect(sandbox.you).toMatchObject({ name: 'Sc', rank: 1 });
  });

  it('keep real games out of scope=sandbox, and scope=all adds both', async () => {
    const w = world();
    const [, , sandboxWinner] = await played(w, { sandbox: true }, ['Sa', 'Sb', 'Sc']);
    const [, , realWinner] = await played(w, {}, ['Ra', 'Rb', 'Rc']);
    expect((await board(w, realWinner!)).entries.map((e: { name: string }) => e.name)).toEqual(['Rc', 'Rb', 'Ra']);
    expect((await board(w, realWinner!, '?scope=sandbox')).entries.map((e: { name: string }) => e.name)).toEqual(['Sc', 'Sb', 'Sa']);
    expect((await board(w, realWinner!, '?scope=all')).total).toBe(6);
    expect((await board(w, sandboxWinner!)).you).toBeNull(); // the sandbox winner has no real row
  });

  it('refuses a scope that does not exist', async () => {
    const w = world();
    const who = await registerPlayer(w.app);
    expect((await w.app.inject({ url: '/api/v1/leaderboard?scope=bots', headers: who.headers })).statusCode).toBe(400);
  });
});
