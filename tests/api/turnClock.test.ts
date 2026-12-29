import { describe, expect, it } from 'vitest';
import { InMemoryGameRepository } from '../../src/store/gameRepository.js';
import { seededRandom, type RandomSource } from '../../src/engine/index.js';
import { fixedDice } from '../helpers.js';
import { newGame, registerPlayer, viewGame, world, type Registered } from './helpers.js';

/** Ann and Bob in a started game with the turn clock on (60s a turn, 120s in debt), and a controllable clock. */
async function table(options: object = {}, dice: [number, number] = [1, 2], repo = new InMemoryGameRepository()) {
  const w = world(repo, 1_000_000, fixedDice(...dice));
  const id = (await newGame(w.app, { startCountdownSeconds: 0, maxPlayers: 2, rollOffForFirstTurn: false, ...options })).state.id as string;
  const [ann, bob] = [await registerPlayer(w.app, 'Ann'), await registerPlayer(w.app, 'Bob')];
  await w.join(id, ann);
  await w.join(id, bob);
  const act = (who: Registered, path: string, payload?: object) =>
    w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/actions/${path}`, headers: who.headers, payload });
  const state = async () => (await viewGame(w.app, id, ann)).state;
  const feed = async () => (await w.app.inject({ url: `/api/v1/games/${id}/events?after=0&limit=500`, headers: ann.headers })).json().events.map((r: { event: { type: string } }) => r.event);
  return { w, id, ann, bob, act, state, feed };
}

describe('turn clock', () => {
  it('starts the first player\'s clock when the game starts, and announces it', async () => {
    const { w, ann, state, feed } = await table();
    expect((await state()).turnClock).toEqual({ playerId: ann.playerId, phase: 'awaiting_roll', endsAt: w.now() + 60_000 });
    expect(await feed()).toContainEqual({ type: 'turn_timer_started', playerId: ann.playerId, phase: 'awaiting_roll', endsAt: w.now() + 60_000 });
    expect(w.liveTimers()).toEqual([60_000]);
  });

  it('rolls for a player who idles, then gives them a fresh clock for the next decision', async () => {
    const { w, ann, state, feed } = await table();
    w.advance(59);
    await w.fireDue();
    expect((await state()).phase).toBe('awaiting_roll'); // not yet
    w.advance(1);
    await w.fireDue(); // nobody made a request
    const s = await state();
    expect(s.phase).toBe('awaiting_buy_decision'); // dice 1+2 land on Baltic Avenue
    expect(s.turnClock).toEqual({ playerId: ann.playerId, phase: 'awaiting_buy_decision', endsAt: w.now() + 60_000 });
    const types = (await feed()).map((e: { type: string }) => e.type);
    expect(types.slice(-4, -1)).toEqual(['turn_timed_out', 'dice_rolled', 'player_moved']);
    expect((await feed()).find((e: { type: string }) => e.type === 'turn_timed_out')).toEqual({ type: 'turn_timed_out', playerId: ann.playerId, action: 'roll_dice' });
  });

  it('declines the purchase for a player who idles, which sends it to auction (it never spends their money)', async () => {
    const { w, ann, bob, act, state } = await table();
    await act(ann, 'roll');
    w.advance(60);
    await w.fireDue();
    const s = await state();
    expect(s.phase).toBe('auction');
    expect(s.auction).toMatchObject({ spaceIndex: 3, currentBidderId: bob.playerId, turnEndsAt: w.now() + 30_000 });
    expect(s.turnClock).toBeNull(); // the auction has its own clock
    expect(s.players.find((p: { id: string }) => p.id === ann.playerId).cash).toBe(1500);
  });

  it('ends the turn of a player who idles, and starts the next player\'s clock', async () => {
    const { w, ann, bob, act, state } = await table();
    await act(ann, 'roll');
    await act(ann, 'decline-property');
    w.advance(30);
    await w.fireDue(); // Bob idles in the auction (passed), then Ann (passed)
    w.advance(30);
    await w.fireDue();
    expect((await state()).phase).toBe('awaiting_end_turn');
    w.advance(60);
    await w.fireDue();
    const s = await state();
    expect(s.phase).toBe('awaiting_roll');
    expect(s.players[s.currentPlayerIndex].id).toBe(bob.playerId);
    expect(s.turnClock).toEqual({ playerId: bob.playerId, phase: 'awaiting_roll', endsAt: w.now() + 60_000 });
  });

  it('gives a fresh clock after a roll that earns another roll (same player, same phase)', async () => {
    const { w, ann, act, state } = await table({}, [2, 2]); // doubles onto Income Tax: pays, and rolls again
    w.advance(40);
    await act(ann, 'roll');
    const s = await state();
    expect(s.phase).toBe('awaiting_roll');
    expect(s.turnClock).toEqual({ playerId: ann.playerId, phase: 'awaiting_roll', endsAt: w.now() + 60_000 });
    expect(w.liveTimers()).toEqual([60_000]);
  });

  it('is not reset by other players\' trades, or by the player\'s own management', async () => {
    const { w, ann, bob, state } = await table();
    const before = (await state()).turnClock;
    w.advance(20);
    const proposed = await w.app.inject({
      method: 'POST', url: `/api/v1/games/${(await state()).id}/trades`, headers: bob.headers,
      payload: { toPlayerId: ann.playerId, give: { cash: 10 }, receive: {} },
    });
    expect(proposed.statusCode).toBe(201);
    expect((await state()).turnClock).toEqual(before);
    expect(w.liveTimers()).toEqual([40_000]);
  });

  it('declares a player bankrupt when they do not settle a debt in time (120s by default)', async () => {
    const { w, ann, bob, act, state } = await table({ startingCash: 100 }, [2, 2]); // doubles onto the $200 tax with $100
    await act(ann, 'roll');
    const owing = await state();
    expect(owing.phase).toBe('resolving_debt');
    expect(owing.turnClock).toEqual({ playerId: ann.playerId, phase: 'resolving_debt', endsAt: w.now() + 120_000 });
    w.advance(119);
    await w.fireDue();
    expect((await state()).phase).toBe('resolving_debt');
    w.advance(1);
    await w.fireDue();
    const over = await state();
    expect(over).toMatchObject({ phase: 'finished', winnerId: bob.playerId, turnClock: null });
    expect(w.liveTimers()).toEqual([]);
  });

  it('has no clock when the limits are 0', async () => {
    const { w, state } = await table({ turnSeconds: 0, debtSeconds: 0 });
    expect((await state()).turnClock).toBeNull();
    expect(w.liveTimers()).toEqual([]);
  });

  it('refuses a late action, but the timeout that passed the turn stands', async () => {
    const { w, ann, act, state } = await table();
    w.advance(61); // the timer has not fired yet (a slow loop): Ann's late request arrives first
    const late = await act(ann, 'roll');
    expect(late.statusCode).toBe(422); // the engine already rolled for her, and now she must decide on the purchase
    const s = await state();
    expect(s.phase).toBe('awaiting_buy_decision');
    expect(s.lastRoll).toEqual([1, 2]);
  });

  it('is applied after a restart if it came due while the server was down', async () => {
    const repo = new InMemoryGameRepository();
    const first = await table({}, [1, 2], repo);
    await first.w.app.close();
    const second = world(repo, first.w.now() + 3_600_000, fixedDice(1, 2));
    await second.app.ready();
    const s = (await viewGame(second.app, first.id, first.ann)).state;
    expect(s.phase).toBe('awaiting_buy_decision');
    expect(second.liveTimers()).toEqual([60_000]);
  });

  it('validates the options', async () => {
    const w = world();
    const host = await registerPlayer(w.app);
    const create = (payload: object) => w.app.inject({ method: 'POST', url: '/api/v1/games', headers: host.headers, payload });
    expect((await create({ turnSeconds: -1 })).statusCode).toBe(400);
    expect((await create({ debtSeconds: 3601 })).statusCode).toBe(400);
    const ok = await create({ turnSeconds: 10, debtSeconds: 20 });
    expect(ok.json().state.options).toMatchObject({ turnSeconds: 10, debtSeconds: 20 });
  });
  describe('forfeiting after repeated timeouts', () => {
    // Three players, so the game goes on after one is removed. Dice 1+2: every roll lands on Baltic Avenue.
    async function three(options: object = {}, random: RandomSource = fixedDice(1, 2)) {
      const w = world(new InMemoryGameRepository(), 1_000_000, random);
      const id = (await newGame(w.app, { maxPlayers: 3, rollOffForFirstTurn: false, auctionTurnSeconds: 0, ...options })).state.id as string;
      const [ann, bob, cy] = [await registerPlayer(w.app, 'Ann'), await registerPlayer(w.app, 'Bob'), await registerPlayer(w.app, 'Cy')];
      for (const p of [ann, bob, cy]) await w.join(id, p);
      w.advance(30);
      await w.fireDue(); // the room starts 30 seconds after the last player joined
      const act = (who: Registered, path: string, payload?: object) =>
        w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/actions/${path}`, headers: who.headers, payload });
      const state = async () => (await viewGame(w.app, id, bob)).state;
      const idle = async (n: number) => { for (let i = 0; i < n; i++) { w.advance(60); await w.fireDue(); } };
      return { w, id, ann, bob, cy, act, state, idle };
    }

    it('counts each timeout the engine has to make for a player', async () => {
      const { ann, state, idle } = await three({ forfeitAfterTimeouts: 3 });
      await idle(2); // roll, then decline (goes to auction, which has no clock here)
      const mid = await state();
      expect(mid.players.find((p: { id: string }) => p.id === ann.playerId).missedTurns).toBe(2);
    });

    it('forfeits on the limit: events, state and turn order', async () => {
      const { w, ann, bob, id, state } = await three({ forfeitAfterTimeouts: 2 });
      w.advance(60);
      await w.fireDue(); // Ann's roll is made for her (1)
      w.advance(60);
      await w.fireDue(); // her purchase is declined for her (2): she is out
      const s = await state();
      const ann_ = s.players.find((p: { id: string }) => p.id === ann.playerId);
      expect(ann_).toMatchObject({ bankrupt: true, left: true });
      const feed = (await w.app.inject({ url: `/api/v1/games/${id}/events?after=0&limit=500`, headers: bob.headers })).json().events.map((r: { event: { type: string } }) => r.event.type);
      expect(feed).toContain('player_forfeited_for_inactivity');
      expect(feed.indexOf('player_forfeited_for_inactivity')).toBeLessThan(feed.indexOf('player_left'));
      expect(s.phase).toBe('auction'); // her declined purchase goes to auction; Bob and Cy play on
    });

    it('does not count a player who acts, and resets the run when they do', async () => {
      const { w, ann, act, state } = await three({ forfeitAfterTimeouts: 3 });
      w.advance(60);
      await w.fireDue(); // missed 1 (rolled for her)
      await act(ann, 'decline-property'); // she is back
      const ann_ = (await state()).players.find((p: { id: string }) => p.id === ann.playerId);
      expect(ann_.missedTurns).toBe(0);
    });

    it('never forfeits when the limit is 0', async () => {
      const { ann, state, idle } = await three({ forfeitAfterTimeouts: 0, auctionTurnSeconds: 30 }, seededRandom(5));
      await idle(12);
      const ann_ = (await state()).players.find((p: { id: string }) => p.id === ann.playerId);
      expect(ann_.left).toBe(false);
    });

    it('also counts auction timeouts, and a forfeit mid-auction leaves the auction running', async () => {
      const { w, ann, bob, cy, act, state } = await three({ forfeitAfterTimeouts: 1, auctionTurnSeconds: 30 });
      await act(ann, 'roll');
      await act(ann, 'decline-property'); // auction: Bob first
      w.advance(30);
      await w.fireDue(); // Bob idles: passed, and removed at once (limit 1)
      const s = await state();
      expect(s.players.find((p: { id: string }) => p.id === bob.playerId)).toMatchObject({ left: true });
      expect(s.phase).toBe('auction');
      expect(s.auction.currentBidderId).toBe(cy.playerId);
    });
  });
});
