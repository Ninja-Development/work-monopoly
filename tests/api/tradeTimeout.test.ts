import { describe, expect, it } from 'vitest';
import { InMemoryGameRepository } from '../../src/store/gameRepository.js';
import { fixedDice } from '../helpers.js';
import { newGame, registerPlayer, viewGame, world, type Registered } from './helpers.js';

/** Ann and Bob in a started game with only the trade timer on, and a controllable clock. */
async function table(options: object = {}, repo = new InMemoryGameRepository()) {
  const w = world(repo, 1_000_000, fixedDice(1, 2));
  const id = (await newGame(w.app, { startCountdownSeconds: 0, maxPlayers: 2, turnSeconds: 0, rollOffForFirstTurn: false, debtSeconds: 0, ...options })).state.id as string;
  const [ann, bob] = [await registerPlayer(w.app, 'Ann'), await registerPlayer(w.app, 'Bob')];
  await w.join(id, ann);
  await w.join(id, bob);
  const propose = (from: Registered, to: Registered, cash = 10) =>
    w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/trades`, headers: from.headers, payload: { toPlayerId: to.playerId, give: { cash }, receive: {} } });
  const answer = (who: Registered, tradeId: string, verb: 'accept' | 'reject') =>
    w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/trades/${tradeId}/${verb}`, headers: who.headers });
  const state = async () => (await viewGame(w.app, id, ann)).state;
  const feed = async () => (await w.app.inject({ url: `/api/v1/games/${id}/events?after=0&limit=500`, headers: ann.headers })).json().events.map((r: { event: unknown }) => r.event);
  return { w, id, ann, bob, propose, answer, state, feed };
}

describe('trade proposals expire', () => {
  it('stamps each proposal with an expiry (120s by default), in the state and the event', async () => {
    const { w, ann, bob, propose, state, feed } = await table();
    const res = await propose(ann, bob);
    const expiresAt = w.now() + 120_000;
    expect(res.json().state.trades[0]).toMatchObject({ fromId: ann.playerId, expiresAt });
    expect(res.json().events[0]).toMatchObject({ type: 'trade_proposed', trade: { expiresAt } });
    expect((await state()).trades[0].expiresAt).toBe(expiresAt);
    expect(await feed()).toContainEqual(expect.objectContaining({ type: 'trade_proposed', trade: expect.objectContaining({ expiresAt }) }));
    expect(w.liveTimers()).toEqual([120_000]);
  });

  it('withdraws a proposal nobody answered, on its own, with an event', async () => {
    const { w, ann, bob, propose, state, feed } = await table();
    const { trades } = (await propose(ann, bob)).json().state;
    w.advance(119);
    await w.fireDue();
    expect((await state()).trades).toHaveLength(1);
    w.advance(1);
    await w.fireDue(); // nobody made a request
    expect((await state()).trades).toEqual([]);
    expect(await feed()).toContainEqual({ type: 'trade_cancelled', tradeId: trades[0].id, reason: 'expired' });
    expect(w.liveTimers()).toEqual([]);
  });

  it('refuses to accept a proposal that has lapsed, even if its timer has not fired yet', async () => {
    const { w, ann, bob, propose, answer } = await table();
    const { trades } = (await propose(ann, bob)).json().state;
    w.advance(121); // late: nothing has fired
    const late = await answer(bob, trades[0].id, 'accept');
    expect(late.statusCode).toBe(404);
    expect(late.json().error.code).toBe('TRADE_NOT_FOUND');
  });

  it('gives each proposal its own deadline and keeps the timer on the earliest', async () => {
    const { w, ann, bob, propose, state } = await table();
    await propose(ann, bob, 10);
    w.advance(50);
    await propose(bob, ann, 20);
    expect(w.liveTimers()).toEqual([70_000]); // the first expires in 70s, the second in 120s
    w.advance(70);
    await w.fireDue();
    const left = (await state()).trades;
    expect(left).toHaveLength(1);
    expect(left[0].give.cash).toBe(20);
    expect(w.liveTimers()).toEqual([50_000]);
  });

  it('does not touch a proposal that was answered in time', async () => {
    const { w, ann, bob, propose, answer, feed } = await table();
    const { trades } = (await propose(ann, bob)).json().state;
    expect((await answer(bob, trades[0].id, 'reject')).statusCode).toBe(200);
    expect(w.liveTimers()).toEqual([]);
    w.advance(500);
    await w.fireDue();
    expect((await feed()).filter((e: { type: string }) => e.type === 'trade_cancelled')).toEqual([]);
  });

  it('never expires with tradeSeconds 0', async () => {
    const { w, ann, bob, propose, state } = await table({ tradeSeconds: 0 });
    const res = await propose(ann, bob);
    expect(res.json().state.trades[0].expiresAt).toBeNull();
    w.advance(100_000);
    await w.fireDue();
    expect((await state()).trades).toHaveLength(1);
  });

  it('survives a restart: still expires on time, and a lapsed one is withdrawn on boot', async () => {
    const repo = new InMemoryGameRepository();
    const first = await table({}, repo);
    await first.propose(first.ann, first.bob);
    await first.w.app.close();

    const early = world(repo, first.w.now() + 30_000, fixedDice(1, 2));
    await early.app.ready();
    expect(early.liveTimers()).toEqual([90_000]); // 120s from the proposal, not from the restart
    await early.app.close();

    const late = world(repo, first.w.now() + 3_600_000, fixedDice(1, 2));
    await late.app.ready();
    await new Promise((r) => setImmediate(r));
    expect((await viewGame(late.app, first.id, first.ann)).state.trades).toEqual([]);
  });

  it('validates the option', async () => {
    const w = world();
    const host = await registerPlayer(w.app);
    const create = (payload: object) => w.app.inject({ method: 'POST', url: '/api/v1/games', headers: host.headers, payload });
    expect((await create({ tradeSeconds: -1 })).statusCode).toBe(400);
    expect((await create({ tradeSeconds: 3601 })).statusCode).toBe(400);
    expect((await create({ tradeSeconds: 30 })).json().state.options.tradeSeconds).toBe(30);
  });
});
