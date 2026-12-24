import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SqliteGameRepository } from '../../src/store/sqliteGameRepository.js';
import { InMemoryGameRepository, type GameRepository } from '../../src/store/gameRepository.js';
import { fixedDice } from '../helpers.js';
import { FAST, newGame, registerPlayer, viewGame, world, type Registered } from './helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'monopoly-auction-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Ann and Bob in a started game; Ann rolls onto Baltic Avenue (dice 1+2) and is ready to decline. */
async function atPurchase(options: object = {}, repo: GameRepository = new InMemoryGameRepository()) {
  const w = world(repo, 1_000_000, fixedDice(1, 2));
  const id = (await newGame(w.app, { ...FAST, ...options })).state.id as string;
  const [ann, bob] = [await registerPlayer(w.app, 'Ann'), await registerPlayer(w.app, 'Bob')];
  await w.join(id, ann);
  await w.join(id, bob);
  const act = (who: Registered, path: string, payload?: object) =>
    w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/actions/${path}`, headers: who.headers, payload });
  await act(ann, 'roll');
  return { w, id, ann, bob, act, decline: () => act(ann, 'decline-property') };
}

describe('auction turn timeout', () => {
  it('gives each bidder 30 seconds, announced in the event feed and the state', async () => {
    const { w, id, ann, bob, decline } = await atPurchase();
    const res = await decline();
    expect(res.json().state.auction).toMatchObject({ currentBidderId: bob.playerId, turnEndsAt: w.now() + 30_000 });
    expect(res.json().events).toContainEqual({ type: 'auction_turn_started', playerId: bob.playerId, turnEndsAt: w.now() + 30_000 });
    expect(w.liveTimers()).toEqual([30_000]);
    expect((await viewGame(w.app, id, ann)).state.auction.turnEndsAt).toBe(w.now() + 30_000);
  });

  it('passes an idle bidder automatically, then gives the next bidder a fresh 30 seconds', async () => {
    const { w, id, ann, bob, decline } = await atPurchase();
    await decline();
    w.advance(29);
    await w.fireDue();
    expect((await viewGame(w.app, id, ann)).state.auction.currentBidderId).toBe(bob.playerId); // not yet

    w.advance(1);
    await w.fireDue(); // Bob's time is up: no request from anyone needed
    const view = await viewGame(w.app, id, ann);
    expect(view.state.auction).toMatchObject({ currentBidderId: ann.playerId, passed: [bob.playerId], turnEndsAt: w.now() + 30_000 });
    const feed = (await w.app.inject({ url: `/api/v1/games/${id}/events?after=0&limit=500`, headers: ann.headers })).json().events.map((r: { event: { type: string } }) => r.event.type);
    expect(feed.slice(-3)).toEqual(['auction_turn_timed_out', 'auction_passed', 'auction_turn_started']);
    expect(feed.filter((t: string) => t === 'auction_turn_timed_out')).toHaveLength(1);

    // Ann idles too: nobody bid, so the property stays with the bank and play moves on
    w.advance(30);
    await w.fireDue();
    const after = await viewGame(w.app, id, ann);
    expect(after.state.phase).toBe('awaiting_end_turn');
    expect(after.state.auction).toBeNull();
    expect(after.state.properties.find((p: { spaceIndex: number }) => p.spaceIndex === 3).ownerId).toBeNull();
    expect(w.liveTimers()).toEqual([]);
  });

  it('restarts the clock for the next bidder every time a bid is made', async () => {
    const { w, id, ann, bob, act, decline } = await atPurchase();
    await decline();
    w.advance(10);
    const bid = await act(bob, 'auction/bid', { amount: 25 });
    expect(bid.json().state.auction).toMatchObject({ currentBidderId: ann.playerId, turnEndsAt: w.now() + 30_000 });
    expect(w.liveTimers()).toEqual([30_000]); // Bob's old deadline is gone

    // Ann runs out of time: Bob, the high bidder, wins
    w.advance(30);
    await w.fireDue();
    const view = await viewGame(w.app, id, bob);
    expect(view.state.phase).toBe('awaiting_end_turn');
    const baltic = view.state.properties.find((p: { spaceIndex: number }) => p.spaceIndex === 3);
    expect(baltic.ownerId).toBe(bob.playerId);
    expect(view.state.players.find((p: { id: string }) => p.id === bob.playerId).cash).toBe(1475);
  });

  it('applies a missed timeout on the next read, and refuses the late bid', async () => {
    const { w, id, ann, bob, act, decline } = await atPurchase();
    await decline();
    w.advance(45); // the timer never fired
    const late = await act(bob, 'auction/bid', { amount: 10 });
    expect(late.statusCode).toBe(409); // Bob's turn already passed
    expect(late.json().error.code).toBe('NOT_YOUR_TURN');
    // ... and the timeout that passed him was still recorded, even though his request failed
    const view = await viewGame(w.app, id, ann);
    expect(view.state.auction).toMatchObject({ currentBidderId: ann.playerId, passed: [bob.playerId] });
  });

  it('counts a bid made just before the deadline', async () => {
    const { w, id, bob, act, decline } = await atPurchase();
    await decline();
    w.advance(29.9);
    expect((await act(bob, 'auction/bid', { amount: 5 })).statusCode).toBe(200);
    expect((await viewGame(w.app, id, bob)).state.auction.highBidderId).toBe(bob.playerId);
  });

  it('can be set per room, or switched off', async () => {
    const quick = await atPurchase({ auctionTurnSeconds: 10 });
    expect((await quick.decline()).json().state.auction.turnEndsAt).toBe(quick.w.now() + 10_000);

    const off = await atPurchase({ auctionTurnSeconds: 0 });
    const res = await off.decline();
    expect(res.json().state.auction.turnEndsAt).toBeNull();
    expect(off.w.liveTimers()).toEqual([]);
    off.w.advance(86_400);
    await off.w.fireDue();
    expect((await viewGame(off.w.app, off.id, off.ann)).state.auction.currentBidderId).toBe(off.bob.playerId); // waits forever, as configured

    const mk = (payload: object) => off.w.app.inject({ method: 'POST', url: '/api/v1/games', headers: off.ann.headers, payload });
    expect((await mk({ auctionTurnSeconds: -1 })).statusCode).toBe(400);
    expect((await mk({ auctionTurnSeconds: 601 })).statusCode).toBe(400);
  });

  it('is re-armed after a restart, and an overdue bidder is passed as soon as the server is back', async () => {
    const path = join(dir, 'auction.db');
    const first = await atPurchase({}, new SqliteGameRepository(path));
    await first.decline();
    first.w.advance(5);
    await first.w.app.close();

    const later = world(new SqliteGameRepository(path), first.w.now() + 10_000, fixedDice());
    await later.app.ready();
    expect(later.liveTimers()).toEqual([15_000]); // 30s deadline, 15s already gone
    await later.app.close();

    const muchLater = world(new SqliteGameRepository(path), first.w.now() + 100_000, fixedDice());
    await muchLater.app.ready();
    const view = await viewGame(muchLater.app, first.id, first.ann);
    expect(view.state.auction).toMatchObject({ currentBidderId: first.ann.playerId, passed: [first.bob.playerId] });
    await muchLater.app.close();
  });
});
