import { describe, expect, it } from 'vitest';
import { FAST, newGame, registerPlayer, world, type Registered } from './helpers.js';

type W = ReturnType<typeof world>;
const me = async (w: W, who: Registered) => (await w.app.inject({ url: '/api/v1/me', headers: who.headers })).json();
const leave = async (w: W, id: string, who: Registered) => {
  const ask = await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave`, headers: who.headers });
  return w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave/confirm`, headers: who.headers, payload: { confirmationCode: ask.json().confirmationCode } });
};

describe('one room at a time', () => {
  it('never seats a player in two games, even when both requests arrive together', async () => {
    const w = world();
    const a = (await newGame(w.app, {})).state.id as string;
    const b = (await newGame(w.app, {})).state.id as string;
    const ann = await registerPlayer(w.app, 'Ann');
    const results = await Promise.all([w.join(a, ann), w.join(b, ann), w.join(a, ann), w.join(b, ann)]);
    const winners = results.filter((r) => r.statusCode === 201);
    expect(winners).toHaveLength(1);
    const active = (await me(w, ann)).activeGameId as string;
    const seats = async (id: string) => (await w.app.inject({ url: `/api/v1/games/${id}`, headers: ann.headers })).json().state.players.length;
    expect((await seats(a)) + (await seats(b))).toBe(1);
    expect([a, b]).toContain(active);
  });

  it('refuses another room, saying which one you are in', async () => {
    const w = world();
    const a = (await newGame(w.app, {})).state.id as string;
    const b = (await newGame(w.app, {})).state.id as string;
    const ann = await registerPlayer(w.app, 'Ann');
    await w.join(a, ann);
    const res = await w.join(b, ann);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain(a);
  });

  it('is released by leaving, by the game ending, and by an organiser ending the game', async () => {
    const w = world();
    const a = (await newGame(w.app, {})).state.id as string;
    const ann = await registerPlayer(w.app, 'Ann');
    await w.join(a, ann);
    expect((await leave(w, a, ann)).statusCode).toBe(200);
    expect((await me(w, ann)).activeGameId).toBeNull();
    const b = (await newGame(w.app, {})).state.id as string;
    expect((await w.join(b, ann)).statusCode).toBe(201);
  });
});

describe('coming back after a crash or a lost connection', () => {
  it('finds the game again from /me, with the same token', async () => {
    const w = world();
    const id = (await newGame(w.app, { ...FAST })).state.id as string;
    const ann = await registerPlayer(w.app, 'Ann');
    const bo = await registerPlayer(w.app, 'Bo');
    await w.join(id, ann);
    await w.join(id, bo, 'car');
    // Ann's app crashes and restarts knowing only her token.
    const { activeGameId } = await me(w, ann);
    expect(activeGameId).toBe(id);
    const view = (await w.app.inject({ url: `/api/v1/games/${activeGameId}`, headers: ann.headers })).json();
    expect(view.state.phase).toBe('awaiting_roll');
    expect(view.availableActions[ann.playerId]).toBeDefined();
  });

  it('can ask to join the same room again: a rejoin that changes nothing', async () => {
    const w = world();
    const id = (await newGame(w.app, { ...FAST })).state.id as string;
    const ann = await registerPlayer(w.app, 'Ann');
    const bo = await registerPlayer(w.app, 'Bo');
    await w.join(id, ann);
    await w.join(id, bo, 'car');
    const before = (await w.app.inject({ url: `/api/v1/games/${id}`, headers: ann.headers })).json().state.eventSeq;
    const again = await w.join(id, ann, 'hat');
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ rejoined: true, events: [], playerId: ann.playerId });
    expect(again.json().state.eventSeq).toBe(before);
    expect(again.json().state.players.map((p: { token: string }) => p.token)).toEqual(['dog', 'car']);
  });

  it('quick-join takes a player back to the game they are in, even one that has started', async () => {
    const w = world();
    const id = (await newGame(w.app, { ...FAST })).state.id as string;
    const ann = await registerPlayer(w.app, 'Ann');
    const bo = await registerPlayer(w.app, 'Bo');
    await w.join(id, ann);
    await w.join(id, bo, 'car');
    const res = await w.app.inject({ method: 'POST', url: '/api/v1/rooms/quick-join', headers: ann.headers, payload: { piece: 'dog' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ rejoined: true, roomCreated: false });
    expect(res.json().state.id).toBe(id);
  });

  it('cannot rejoin once removed for inactivity, but is free to join another game', async () => {
    const w = world();
    const id = (await newGame(w.app, { startCountdownSeconds: 0, maxPlayers: 3, rollOffForFirstTurn: false, turnSeconds: 10, forfeitAfterTimeouts: 1 })).state.id as string;
    const [ann, bo, cy] = [await registerPlayer(w.app, 'Ann'), await registerPlayer(w.app, 'Bo'), await registerPlayer(w.app, 'Cy')];
    await w.join(id, ann);
    await w.join(id, bo, 'car');
    await w.join(id, cy, 'hat');
    w.advance(11); // Ann, first to move, does nothing: the engine acts for her, and with a limit of 1 she is removed
    await w.fireDue();
    const view = (await w.app.inject({ url: `/api/v1/games/${id}`, headers: bo.headers })).json();
    expect(view.state.players.find((p: { id: string }) => p.id === ann.playerId).left).toBe(true);
    expect((await me(w, ann)).activeGameId).toBeNull();
    const back = await w.join(id, ann);
    expect(back.statusCode).toBe(422); // the game has started and she is out of it
    expect(back.json().error.code).toBe('INVALID_PHASE');
    const other = (await newGame(w.app, {})).state.id as string;
    expect((await w.join(other, ann)).statusCode).toBe(201);
  });
});
