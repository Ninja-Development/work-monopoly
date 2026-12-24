import { describe, expect, it } from 'vitest';
import { newGame, registerPlayer, world, type Registered } from './helpers.js';

const board = (w: ReturnType<typeof world>, who: Registered, query = '') => w.app.inject({ url: `/api/v1/leaderboard${query}`, headers: who.headers });

/** Fills a 3-seat room (so it starts at once) with new players. */
async function threePlayerGame(w: ReturnType<typeof world>) {
  const id = (await newGame(w.app, { maxPlayers: 3, turnSeconds: 0, debtSeconds: 0 })).state.id as string;
  const players: Registered[] = [];
  for (const name of ['Ann', 'Bob', 'Cy']) {
    const p = await registerPlayer(w.app, name);
    expect((await w.join(id, p, ['dog', 'car', 'hat'][players.length])).statusCode).toBe(201);
    players.push(p);
  }
  return { id, players: players as [Registered, Registered, Registered] };
}

async function leave(w: ReturnType<typeof world>, id: string, who: Registered) {
  const ask = await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave`, headers: who.headers });
  const done = await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave/confirm`, headers: who.headers, payload: { confirmationCode: ask.json().confirmationCode } });
  expect(done.statusCode).toBe(200);
  return done.json();
}

describe('the leaderboard over HTTP', () => {
  it('needs a token', async () => {
    const w = world();
    expect((await w.app.inject({ url: '/api/v1/leaderboard' })).statusCode).toBe(401);
  });

  it('is empty at first, with no row for you', async () => {
    const w = world();
    const ann = await registerPlayer(w.app, 'Ann');
    expect((await board(w, ann)).json()).toEqual({ entries: [], total: 0, you: null });
  });

  it('awards 4, 3 and 0 to the places of a three-player game, and shows your own row', async () => {
    const w = world();
    const { id, players: [ann, bob, cy] } = await threePlayerGame(w);
    expect((await board(w, ann)).json().total).toBe(0); // nothing counts until the game is over

    await leave(w, id, ann); // out first: last place
    const last = await leave(w, id, cy); // out second: 2nd place, Bob is left and wins
    expect(last.state.phase).toBe('finished');
    expect(last.state.placements.map((p: { name: string; place: number; points: number }) => [p.name, p.place, p.points])).toEqual([['Bob', 1, 4], ['Cy', 2, 3], ['Ann', 3, 0]]);
    expect(last.events.at(-1)).toMatchObject({ type: 'game_over', winnerId: bob.playerId, placements: last.state.placements });

    const res = await board(w, ann);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(3);
    expect(body.entries.map((e: { rank: number; name: string; points: number; games: number; wins: number }) => [e.rank, e.name, e.points, e.games, e.wins])).toEqual([
      [1, 'Bob', 4, 1, 1],
      [2, 'Cy', 3, 1, 0],
      [3, 'Ann', 0, 1, 0],
    ]);
    expect(body.entries.map((e: { playerId: string }) => e.playerId)).toEqual([bob.playerId, cy.playerId, ann.playerId]);
    expect(body.you).toEqual(body.entries[2]); // Ann sees her own row
  });

  it('adds a second game to the same rows rather than creating new ones', async () => {
    const w = world();
    const first = await threePlayerGame(w);
    await leave(w, first.id, first.players[0]);
    await leave(w, first.id, first.players[2]);

    // The same three play again: they are free to. Ann wins this time, Cy is 2nd again, Bob is last.
    const id = (await newGame(w.app, { maxPlayers: 3, turnSeconds: 0, debtSeconds: 0 })).state.id as string;
    for (const [i, p] of first.players.entries()) expect((await w.join(id, p, ['dog', 'car', 'hat'][i])).statusCode).toBe(201);
    await leave(w, id, first.players[1]);
    await leave(w, id, first.players[2]);

    const body = (await board(w, first.players[0])).json();
    expect(body.total).toBe(3); // still three players, not six rows
    const byName = Object.fromEntries(body.entries.map((e: { name: string }) => [e.name, e]));
    expect(byName.Ann).toMatchObject({ points: 4, games: 2, wins: 1 });
    expect(byName.Bob).toMatchObject({ points: 4, games: 2, wins: 1 });
    expect(byName.Cy).toMatchObject({ points: 6, games: 2, wins: 0 }); // steady 2nd places beat one win and one last
    expect(body.entries.map((e: { name: string; rank: number }) => e.rank)).toEqual([1, 2, 2]); // Ann and Bob are level on points, wins and games
    expect(body.entries[0].name).toBe('Cy');
  });

  it('pages with limit and offset, and refuses nonsense', async () => {
    const w = world();
    const { id, players: [ann, , cy] } = await threePlayerGame(w);
    await leave(w, id, ann);
    await leave(w, id, cy);
    const page = (await board(w, ann, '?limit=1&offset=1')).json();
    expect(page.total).toBe(3);
    expect(page.entries.map((e: { name: string }) => e.name)).toEqual(['Cy']);
    for (const q of ['?limit=0', '?limit=101', '?offset=-1', '?limit=abc']) {
      const res = await board(w, ann, q);
      expect(res.statusCode, q).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_ERROR');
    }
  });
});
