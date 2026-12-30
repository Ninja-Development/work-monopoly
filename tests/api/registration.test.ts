import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/api/server.js';
import { seededRandom } from '../../src/engine/index.js';
import { InMemoryGameRepository } from '../../src/store/gameRepository.js';
import { SqliteGameRepository } from '../../src/store/sqliteGameRepository.js';
import { FAST, joinAs, newGame, registerPlayer } from './helpers.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe.each([
  ['in-memory', () => new InMemoryGameRepository()],
  ['sqlite', () => new SqliteGameRepository(':memory:')],
])('registration (%s)', (_n, makeRepo) => {
  const make = () => buildApp({ repo: makeRepo(), random: seededRandom(1) });
  const post = (app: ReturnType<typeof make>, url: string, headers: Record<string, string>, payload?: object) =>
    app.inject({ method: 'POST', url, headers, payload });

  it('needs only a name, and returns a GUID identity plus a separate GUID secret', async () => {
    const app = make();
    const res = await app.inject({ method: 'POST', url: '/api/v1/register', payload: { name: '  Ann  ' } });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.name).toBe('Ann'); // trimmed
    expect(body.playerId).toMatch(UUID);
    expect(body.token).toMatch(UUID);
    expect(body.token).not.toBe(body.playerId); // the id is public in game state, so it can't be the credential
  });

  it('rejects a taken name ignoring case and spacing, and bad names', async () => {
    const app = make();
    await registerPlayer(app, 'Ann');
    for (const name of ['Ann', 'ann', '  ANN ', '\uFF21nn' /* fullwidth A */]) {
      const res = await app.inject({ method: 'POST', url: '/api/v1/register', payload: { name } });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('NAME_TAKEN');
    }
    for (const payload of [{}, { name: '' }, { name: '   ' }, { name: 'x'.repeat(41) }, { name: 5 }]) {
      expect((await app.inject({ method: 'POST', url: '/api/v1/register', payload })).statusCode).toBe(400);
    }
    expect((await registerPlayer(app, 'Anna')).name).toBe('Anna'); // a different name is fine
  });

  it('lets exactly one of several simultaneous registrations of a name win', async () => {
    const app = make();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => app.inject({ method: 'POST', url: '/api/v1/register', payload: { name: 'Race' } })),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(results.filter((r) => r.statusCode === 409)).toHaveLength(4);
  });

  it('keeps every other endpoint closed to unregistered callers', async () => {
    const app = make();
    const host = await registerPlayer(app);
    const game = (await app.inject({ method: 'POST', url: '/api/v1/games', headers: host.headers, payload: {} })).json();
    const id = game.state.id;
    const forged = { authorization: 'Bearer 00000000-0000-4000-8000-000000000000' };
    const calls: [string, string, object | undefined][] = [
      ['GET', '/api/v1/me', undefined],
      ['POST', '/api/v1/games', {}],
      ['GET', `/api/v1/games/${id}`, undefined],
      ['POST', `/api/v1/games/${id}/players`, { piece: 'dog' }],
      ['POST', `/api/v1/games/${id}/actions/roll`, undefined],
      ['POST', `/api/v1/games/${id}/trades`, { toPlayerId: 'x' }],
    ];
    for (const headers of [{}, forged, { authorization: 'Bearer' }, { authorization: 'Basic abc' }]) {
      for (const [method, url, payload] of calls) {
        const res = await app.inject({ method: method as 'GET' | 'POST', url, headers, payload });
        expect(res.statusCode, `${method} ${url}`).toBe(401);
        expect(res.json().error.code).toBe('NOT_REGISTERED');
      }
    }
    // The public doors stay open
    expect((await app.inject({ url: '/health' })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/v1/openapi.json' })).statusCode).toBe(200);
  });

  it('uses the registered name and id when joining, so nobody can pose under another name', async () => {
    const app = make();
    const id = (await newGame(app)).state.id;
    const ann = await registerPlayer(app, 'Ann');
    const joined = await post(app, `/api/v1/games/${id}/players`, ann.headers, { piece: 'dog', name: 'Mallory' });
    expect(joined.statusCode).toBe(201);
    expect(joined.json().playerId).toBe(ann.playerId);
    expect(joined.json().state.players).toMatchObject([{ id: ann.playerId, name: 'Ann', token: 'dog' }]);
    expect((await post(app, `/api/v1/games/${id}/players`, ann.headers, {})).statusCode).toBe(400); // piece required
  });

  it('does not seat anyone twice: asking again is a rejoin', async () => {
    const app = make();
    const id = (await newGame(app)).state.id;
    const ann = await registerPlayer(app, 'Ann');
    await post(app, `/api/v1/games/${id}/players`, ann.headers, { piece: 'dog' });
    const again = await post(app, `/api/v1/games/${id}/players`, ann.headers, { piece: 'car' });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ rejoined: true, events: [], playerId: ann.playerId });
    expect(again.json().state.players[0].token).toBe('dog'); // the piece they asked for the second time is ignored
    const view = (await app.inject({ url: `/api/v1/games/${id}`, headers: ann.headers })).json();
    expect(view.state.players).toHaveLength(1);
  });

  it('refuses to join a second unfinished game, even one that has not started', async () => {
    const app = make();
    const a = (await newGame(app)).state.id as string;
    const b = (await newGame(app)).state.id as string;
    const ann = await registerPlayer(app, 'Ann');
    expect((await post(app, `/api/v1/games/${a}/players`, ann.headers, { piece: 'dog' })).statusCode).toBe(201);
    const second = await post(app, `/api/v1/games/${b}/players`, ann.headers, { piece: 'dog' });
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe('ALREADY_IN_GAME');
    expect(second.json().error.message).toContain(a);
    expect((await app.inject({ url: '/api/v1/me', headers: ann.headers })).json()).toEqual({ playerId: ann.playerId, name: 'Ann', tokenExpiresAt: null, activeGameId: a });
    // Game b was not touched
    const viewB = (await app.inject({ url: `/api/v1/games/${b}`, headers: ann.headers })).json();
    expect(viewB.state.players).toEqual([]);
  });

  it('lets a player who tries to join two games at the same moment into only one', async () => {
    const app = make();
    const a = (await newGame(app)).state.id as string;
    const b = (await newGame(app)).state.id as string;
    const ann = await registerPlayer(app, 'Ann');
    const results = await Promise.all(
      [a, b, a, b].map((g) => post(app, `/api/v1/games/${g}/players`, ann.headers, { piece: 'dog' })),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    const me = (await app.inject({ url: '/api/v1/me', headers: ann.headers })).json();
    expect([a, b]).toContain(me.activeGameId);
  });

  it('frees a player once their game is finished, or once they are bankrupt', async () => {
    const repo = makeRepo();
    const app = buildApp({ repo, random: seededRandom(1) });
    const a = (await newGame(app)).state.id as string;
    const b = (await newGame(app)).state.id as string;
    const ann = await joinAs(app, a, 'Ann', 'dog');
    const bob = await joinAs(app, a, 'Bob', 'car');
    // Bob goes bankrupt in game a: force it directly in storage (the engine rules are tested elsewhere)
    const game = (await repo.get(a))!;
    const bust = { ...game, players: game.players.map((p) => (p.id === bob.playerId ? { ...p, bankrupt: true } : p)) };
    await repo.save(bust);
    expect((await post(app, `/api/v1/games/${b}/players`, bob.headers, { piece: 'car' })).statusCode).toBe(201);
    expect((await app.inject({ url: '/api/v1/me', headers: bob.headers })).json().activeGameId).toBe(b);
    // Ann is still in the unfinished game a, so she is held there ...
    const c = (await newGame(app)).state.id as string;
    expect((await post(app, `/api/v1/games/${c}/players`, ann.headers, { piece: 'hat' })).statusCode).toBe(409);
    // ... until it finishes
    await repo.save({ ...bust, phase: 'finished', winnerId: ann.playerId });
    expect((await app.inject({ url: '/api/v1/me', headers: ann.headers })).json().activeGameId).toBeNull();
    expect((await post(app, `/api/v1/games/${c}/players`, ann.headers, { piece: 'hat' })).statusCode).toBe(201);
  });

  it('forbids a registered player who has not joined from acting in a game', async () => {
    const app = make();
    const id = (await newGame(app, FAST)).state.id as string;
    const ann = await joinAs(app, id, 'Ann', 'dog');
    await joinAs(app, id, 'Bob', 'car');
    void ann;
    const outsider = await registerPlayer(app, 'Zed');
    const res = await post(app, `/api/v1/games/${id}/actions/roll`, outsider.headers);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('NOT_IN_GAME');
    // ... but may watch
    expect((await app.inject({ url: `/api/v1/games/${id}`, headers: outsider.headers })).statusCode).toBe(200);
  });

  it('uses one identity across games, so a finished player keeps their id', async () => {
    const repo = makeRepo();
    const app = buildApp({ repo });
    const a = (await newGame(app)).state.id as string;
    const b = (await newGame(app)).state.id as string;
    const ann = await joinAs(app, a, 'Ann', 'dog');
    await repo.save({ ...(await repo.get(a))!, phase: 'finished' });
    const joined = await post(app, `/api/v1/games/${b}/players`, ann.headers, { piece: 'dog' });
    expect(joined.json().playerId).toBe(ann.playerId);
  });
});
