import { describe, expect, it, vi } from 'vitest';
import { FAST, newGame, registerPlayer, world, type Registered } from './helpers.js';
import { ADMIN_SESSION_MS } from '../../src/api/adminAuth.js';

type W = ReturnType<typeof world>;

async function login(w: W, password = 'monopoly') {
  const res = await w.app.inject({ method: 'POST', url: '/api/v1/admin/login', payload: { password } });
  return { res, headers: { authorization: `Bearer ${res.json().token ?? 'none'}` } };
}
const call = (w: W, headers: Record<string, string>, method: 'GET' | 'POST', url: string, payload?: object) => w.app.inject({ method, url: `/api/v1/admin${url}`, headers, payload });

/** A started two-player game: the players have rolled nothing yet. */
async function started(w: W, extra: object = {}) {
  const id = (await newGame(w.app, { ...FAST, ...extra })).state.id as string;
  const a = await registerPlayer(w.app, `A${id.slice(0, 4)}`);
  const b = await registerPlayer(w.app, `B${id.slice(0, 4)}`);
  await w.join(id, a, 'dog');
  await w.join(id, b, 'car');
  return { id, a, b };
}
const state = async (w: W, id: string, who: Registered) => (await w.app.inject({ url: `/api/v1/games/${id}`, headers: who.headers })).json();

describe('admin login', () => {
  it('gives a token for the password', async () => {
    const w = world();
    const { res } = await login(w);
    expect(res.statusCode).toBe(200);
    expect(res.json().token).toBeTruthy();
    expect(res.json().expiresAt).toBe(w.now() + ADMIN_SESSION_MS);
  });

  it('refuses a wrong password, and every admin endpoint without a token', async () => {
    const w = world();
    const bad = await login(w, 'nope');
    expect(bad.res.statusCode).toBe(401);
    expect(bad.res.json().error.code).toBe('NOT_ADMIN');
    for (const [method, url] of [['GET', '/overview'], ['GET', '/games'], ['GET', '/players'], ['POST', '/leaderboard/clear'], ['POST', '/server/restart']] as const) {
      const res = await call(w, {}, method, url);
      expect(res.statusCode, url).toBe(401);
      expect(res.json().error.code).toBe('NOT_ADMIN');
    }
  });

  it('does not take a player token, nor does a player route take an admin token', async () => {
    const w = world();
    const player = await registerPlayer(w.app);
    expect((await call(w, player.headers, 'GET', '/overview')).statusCode).toBe(401);
    const { headers } = await login(w);
    expect((await w.app.inject({ url: '/api/v1/me', headers })).statusCode).toBe(401);
  });

  it('can use a custom password, and not the default then', async () => {
    const w = world(undefined, 1_000_000, undefined, undefined, { adminPassword: 'hunter2' });
    expect((await login(w, 'monopoly')).res.statusCode).toBe(401);
    expect((await login(w, 'hunter2')).res.statusCode).toBe(200);
  });

  it('lapses after eight hours, and on logout', async () => {
    const w = world();
    const { headers } = await login(w);
    expect((await call(w, headers, 'GET', '/overview')).statusCode).toBe(200);
    expect((await call(w, headers, 'POST', '/logout')).statusCode).toBe(200);
    expect((await call(w, headers, 'GET', '/overview')).statusCode).toBe(401);
    const second = await login(w);
    w.advance(ADMIN_SESSION_MS / 1000 + 1);
    expect((await call(w, second.headers, 'GET', '/overview')).statusCode).toBe(401);
  });

  it('throttles an address that keeps guessing', async () => {
    const w = world(undefined, 1_000_000, undefined, undefined, { rateLimits: { registerPerHour: 0, requestsPerMinute: 0, authFailuresPerMinute: 3 } });
    for (let i = 0; i < 3; i++) expect((await login(w, `guess${i}`)).res.statusCode).toBe(401);
    const blocked = await login(w, 'monopoly'); // even the right password is refused now
    expect(blocked.res.statusCode).toBe(429);
  });
});

describe('overview, games and players', () => {
  it('counts what is there', async () => {
    const w = world();
    const { headers } = await login(w);
    await started(w);
    await newGame(w.app, {}); // a room nobody joined
    const o = (await call(w, headers, 'GET', '/overview')).json();
    expect(o.games.awaiting_roll).toBe(1);
    expect(o.games.lobby).toBe(1);
    expect(o.players).toBeGreaterThanOrEqual(4);
    expect(o.canRestart).toBe(false);
    expect(o.uptimeSeconds).toBe(0);
  });

  it('lists every game in any phase, and every player with the game they are in', async () => {
    const w = world();
    const { headers } = await login(w);
    const { id, a } = await started(w);
    const games = (await call(w, headers, 'GET', '/games')).json();
    expect(games.games.find((g: { id: string }) => g.id === id)).toMatchObject({ phase: 'awaiting_roll', sandbox: false });
    const players = (await call(w, headers, 'GET', '/players')).json().players;
    expect(players.find((p: { id: string }) => p.id === a.playerId)).toMatchObject({ name: a.name, activeGameId: id });
  });
});

describe('restarting a game', () => {
  it('puts the same players back at the start of a fresh game, keeping the id and the event numbering', async () => {
    const w = world();
    const { headers } = await login(w);
    const { id, a, b } = await started(w);
    const before = await state(w, id, a);
    const mover = before.state.players[before.state.currentPlayerIndex].id === a.playerId ? a : b;
    expect((await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/actions/roll`, headers: mover.headers })).statusCode).toBe(200);
    const mid = await state(w, id, a);
    expect(mid.state.eventSeq).toBeGreaterThan(before.state.eventSeq);

    const res = await call(w, headers, 'POST', `/games/${id}/restart`);
    expect(res.statusCode).toBe(200);
    const after = res.json();
    expect(after.events.map((e: { type: string }) => e.type).slice(0, 2)).toEqual(['game_restarted', 'game_started']);
    expect(after.state.id).toBe(id);
    expect(after.state.phase).toBe('awaiting_roll');
    expect(after.state.players.map((p: { id: string; cash: number; position: number }) => [p.id, p.cash, p.position])).toEqual([[a.playerId, 1500, 0], [b.playerId, 1500, 0]]);
    expect(after.state.eventSeq).toBeGreaterThan(mid.state.eventSeq); // numbering carries on, so feeds do not clash
    const feed = (await w.app.inject({ url: `/api/v1/games/${id}/events?after=0&limit=200`, headers: a.headers })).json();
    const seqs = feed.events.map((e: { seq: number }) => e.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it('does not restart a room that has not started, nor a finished game, nor an unknown one', async () => {
    const w = world();
    const { headers } = await login(w);
    const room = (await newGame(w.app, {})).state.id as string;
    expect((await call(w, headers, 'POST', `/games/${room}/restart`)).statusCode).toBe(422);
    const { id } = await started(w);
    await call(w, headers, 'POST', `/games/${id}/abort`);
    const again = await call(w, headers, 'POST', `/games/${id}/restart`);
    expect(again.statusCode).toBe(422);
    expect(again.json().error.code).toBe('INVALID_PHASE');
    expect((await call(w, headers, 'POST', '/games/nope/restart')).statusCode).toBe(404);
  });

  it('leaves out a player who has left', async () => {
    const w = world();
    const { headers } = await login(w);
    // (leaving a two-player game would end it, so use three seats)
    const three = (await newGame(w.app, { ...FAST, maxPlayers: 3, startCountdownSeconds: 30 })).state.id as string;
    const ps: Registered[] = [];
    for (const [i, piece] of ['dog', 'car', 'hat'].entries()) {
      const p = await registerPlayer(w.app, `T${i}${three.slice(0, 3)}`);
      expect((await w.join(three, p, piece)).statusCode).toBe(201);
      ps.push(p);
    }
    const q = await w.app.inject({ method: 'POST', url: `/api/v1/games/${three}/leave`, headers: ps[0]!.headers });
    await w.app.inject({ method: 'POST', url: `/api/v1/games/${three}/leave/confirm`, headers: ps[0]!.headers, payload: { confirmationCode: q.json().confirmationCode } });
    const raw = await call(w, headers, 'POST', `/games/${three}/restart`);
    expect(raw.body).toContain('state');
    const res = raw.json();
    expect(res.state.players.map((p: { id: string }) => p.id)).toEqual([ps[1]!.playerId, ps[2]!.playerId]);
  });
});

describe('ending and deleting games', () => {
  it('abort finishes a game with no winner and scores nobody, freeing its players', async () => {
    const w = world();
    const { headers } = await login(w);
    const { id, a } = await started(w);
    const res = await call(w, headers, 'POST', `/games/${id}/abort`);
    expect(res.statusCode).toBe(200);
    expect(res.json().state).toMatchObject({ phase: 'finished', winnerId: null, placements: [] });
    expect(res.json().events.map((e: { type: string }) => e.type)).toEqual(['game_aborted']);
    expect((await w.app.inject({ url: '/api/v1/leaderboard?scope=all', headers: a.headers })).json().total).toBe(0);
    expect((await w.app.inject({ url: '/api/v1/me', headers: a.headers })).json().activeGameId).toBeNull();
    expect((await call(w, headers, 'POST', `/games/${id}/abort`)).statusCode).toBe(422); // already over
  });

  it('delete removes a game and its timers, and is a 404 the second time', async () => {
    const w = world();
    const { headers } = await login(w);
    const { id, a } = await started(w, { turnSeconds: 60 });
    expect(w.liveTimers().length).toBeGreaterThan(0);
    expect((await call(w, headers, 'POST', `/games/${id}/delete`)).json()).toEqual({ deleted: id });
    expect((await w.app.inject({ url: `/api/v1/games/${id}`, headers: a.headers })).statusCode).toBe(404);
    expect(w.liveTimers()).toEqual([]);
    expect((await call(w, headers, 'POST', `/games/${id}/delete`)).statusCode).toBe(404);
  });
});

describe('removing and banning players', () => {
  it('takes a player out of their game and revokes their token', async () => {
    const w = world();
    const { headers } = await login(w);
    const { id, a, b } = await started(w);
    const res = await call(w, headers, 'POST', `/players/${a.playerId}/remove`, {});
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ removedPlayerId: a.playerId, banned: false, leftGames: [id] });
    expect((await w.app.inject({ url: '/api/v1/me', headers: a.headers })).statusCode).toBe(401);
    const game = await state(w, id, b);
    expect(game.state.phase).toBe('finished'); // the other player is the last one standing
    expect(game.state.winnerId).toBe(b.playerId);
    // not banned: the name can be registered again
    expect((await w.app.inject({ method: 'POST', url: '/api/v1/register', payload: { name: a.name } })).statusCode).toBe(201);
  });

  it('a ban stops the name registering again, until lifted', async () => {
    const w = world();
    const { headers } = await login(w);
    const cheat = await registerPlayer(w.app, 'Cheater');
    expect((await call(w, headers, 'POST', `/players/${cheat.playerId}/remove`, { ban: true })).json().banned).toBe(true);
    const again = await w.app.inject({ method: 'POST', url: '/api/v1/register', payload: { name: '  CHEATER ' } });
    expect(again.statusCode).toBe(403);
    expect(again.json().error.code).toBe('NAME_BANNED');
    expect((await call(w, headers, 'GET', '/overview')).json().bannedNames).toEqual(['Cheater']);
    expect((await call(w, headers, 'POST', '/bans/remove', { name: 'cheater' })).statusCode).toBe(200);
    expect((await w.app.inject({ method: 'POST', url: '/api/v1/register', payload: { name: 'Cheater' } })).statusCode).toBe(201);
    expect((await call(w, headers, 'POST', '/bans/remove', { name: 'cheater' })).statusCode).toBe(404);
  });

  it('knows an unknown player', async () => {
    const w = world();
    const { headers } = await login(w);
    const res = await call(w, headers, 'POST', '/players/nobody/remove', {});
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('UNKNOWN_PLAYER');
  });

  it('keeps what a removed player already scored', async () => {
    const w = world();
    const { headers } = await login(w);
    const { id, a, b } = await started(w);
    const q = await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave`, headers: a.headers });
    await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave/confirm`, headers: a.headers, payload: { confirmationCode: q.json().confirmationCode } });
    await call(w, headers, 'POST', `/players/${b.playerId}/remove`, {});
    const viewer = await registerPlayer(w.app);
    const names = (await w.app.inject({ url: '/api/v1/leaderboard', headers: viewer.headers })).json().entries.map((e: { name: string }) => e.name);
    expect(names).toEqual(expect.arrayContaining([a.name, b.name]));
  });
});

describe('clearing the leaderboard', () => {
  async function finishedGame(w: W, options: object) {
    const { id, a, b } = await started(w, options);
    const q = await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave`, headers: a.headers });
    await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave/confirm`, headers: a.headers, payload: { confirmationCode: q.json().confirmationCode } });
    return b;
  }
  const total = async (w: W, who: Registered, scope: string) => (await w.app.inject({ url: `/api/v1/leaderboard?scope=${scope}`, headers: who.headers })).json().total;

  it('clears one scope at a time', async () => {
    const w = world();
    const { headers } = await login(w);
    const realWinner = await finishedGame(w, {});
    await finishedGame(w, { sandbox: true, bots: 1 });
    expect([await total(w, realWinner, 'real'), await total(w, realWinner, 'sandbox')]).toEqual([2, 2]);
    expect((await call(w, headers, 'POST', '/leaderboard/clear', { scope: 'sandbox' })).json()).toEqual({ scope: 'sandbox', clearedResults: 2 });
    expect([await total(w, realWinner, 'real'), await total(w, realWinner, 'sandbox')]).toEqual([2, 0]);
    expect((await call(w, headers, 'POST', '/leaderboard/clear', { scope: 'all' })).json().clearedResults).toBe(2);
    expect(await total(w, realWinner, 'all')).toBe(0);
  });

  it('needs a scope, so nothing is cleared by accident', async () => {
    const w = world();
    const { headers } = await login(w);
    expect((await call(w, headers, 'POST', '/leaderboard/clear', {})).statusCode).toBe(400);
    expect((await call(w, headers, 'POST', '/leaderboard/clear', { scope: 'everything' })).statusCode).toBe(400);
  });
});

describe('restarting the server', () => {
  it('answers 202 and then calls the restart hook', async () => {
    const onRestart = vi.fn();
    const w = world(undefined, 1_000_000, undefined, undefined, { onRestart });
    const { headers } = await login(w);
    expect((await call(w, headers, 'GET', '/overview')).json().canRestart).toBe(true);
    const res = await call(w, headers, 'POST', '/server/restart');
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ restarting: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(onRestart).toHaveBeenCalledTimes(1);
  });

  it('says so when this server cannot restart itself', async () => {
    const w = world();
    const { headers } = await login(w);
    const res = await call(w, headers, 'POST', '/server/restart');
    expect(res.statusCode).toBe(501);
  });
});

describe('deleting all played games', () => {
  it('removes finished games and every result, and keeps games in progress and players', async () => {
    const w = world();
    const { headers } = await login(w);
    const done = await started(w);
    const q = await w.app.inject({ method: 'POST', url: `/api/v1/games/${done.id}/leave`, headers: done.a.headers });
    await w.app.inject({ method: 'POST', url: `/api/v1/games/${done.id}/leave/confirm`, headers: done.a.headers, payload: { confirmationCode: q.json().confirmationCode } });
    const running = await started(w);
    const players = (await call(w, headers, 'GET', '/players')).json().players.length;

    const res = await call(w, headers, 'POST', '/games/delete-played');
    expect(res.json()).toEqual({ deletedGames: 1, clearedResults: 2 });
    expect((await call(w, headers, 'GET', '/games')).json().games.map((g: { id: string }) => g.id)).toEqual([running.id]);
    expect((await w.app.inject({ url: `/api/v1/games/${done.id}`, headers: done.b.headers })).statusCode).toBe(404);
    expect((await w.app.inject({ url: '/api/v1/leaderboard?scope=all', headers: done.b.headers })).json()).toMatchObject({ total: 0 });
    expect((await call(w, headers, 'GET', '/players')).json().players).toHaveLength(players);
    expect((await call(w, headers, 'POST', '/games/delete-played')).json()).toEqual({ deletedGames: 0, clearedResults: 0 });
  });

  it('needs the organiser', async () => {
    const w = world();
    expect((await call(w, {}, 'POST', '/games/delete-played')).statusCode).toBe(401);
  });
});
