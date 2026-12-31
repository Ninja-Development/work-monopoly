// Regression tests for faults found by Breaker-App: one per fault, plus the edges around each.
import { describe, expect, it } from 'vitest';
import { applyAction, availableActions, type Action, type GameState } from '../../src/engine/index.js';
import { MAX_OPEN_TRADES } from '../../src/engine/data/options.js';
import { fixedDice, setPlayer, setProperty, startedGameN } from '../helpers.js';

const BROWN = [1, 3];
const LIGHT_BLUE = [6, 8, 9];
const RAILROADS = [5, 15];
const act = (s: GameState, id: string, a: Action) => applyAction(s, id, a, fixedDice());
const own = (s: GameState, id: string, spaces: number[]) => spaces.reduce((acc, i) => setProperty(acc, i, { ownerId: id }), s);
const levels = (s: GameState, spaces: number[]) => spaces.map((i) => s.properties.find((p) => p.spaceIndex === i)!.buildings);
const build = (s: GameState, spaces: number[], counts: number[]) => spaces.reduce((acc, i, n) => setProperty(acc, i, { buildings: counts[n]! }), s);
const current = (s: GameState) => s.players[s.currentPlayerIndex]!.id;
const leave = (s: GameState, id: string) => act(s, id, { type: 'leave_game' });

/** Passes every auction until none is left, returning the spaces that went under the hammer. */
function passAll(state: GameState) {
  let s = state;
  const offered: number[] = [];
  for (let i = 0; i < 50 && s.phase === 'auction'; i++) {
    const a = s.auction!;
    if (a.spaceIndex !== null && !offered.includes(a.spaceIndex)) offered.push(a.spaceIndex);
    s = act(s, a.currentBidderId, { type: 'auction_pass' }).state;
  }
  return { state: s, offered };
}

/** Three players: Ann (to move) has the browns, Bob the light blues, Cy two railroads. One house left. */
function houseAuction(extra: Partial<GameState> = {}) {
  const g = startedGameN(3);
  const [ann, bob, cy] = g.ids as [string, string, string];
  let s = own(own(own(g.state, ann, BROWN), bob, LIGHT_BLUE), cy, RAILROADS);
  s = { ...s, ...extra, bank: { houses: 1, hotels: 12 } };
  const r = act(s, ann, { type: 'build', spaceIndex: 1 });
  expect(r.state.auction?.kind).toBe('house');
  return { state: r.state, ann, bob, cy };
}

describe('leaving while a building is being auctioned', () => {
  it('auctions the leaver\'s properties once the building auction ends', () => {
    const { state, cy } = houseAuction();
    const left = leave(state, cy).state;
    expect(left.pendingAuctions).toEqual(RAILROADS);
    const done = passAll(left);
    expect(done.offered).toEqual(RAILROADS);
    expect(done.state.pendingAuctions).toEqual([]);
    expect(done.state.phase).toBe('awaiting_roll');
  });

  it('does the same when the building is won rather than left unsold', () => {
    const { state, cy } = houseAuction();
    let s = leave(state, cy).state;
    s = act(s, s.auction!.currentBidderId, { type: 'auction_bid', amount: 10 }).state;
    while (s.auction?.kind === 'house') s = act(s, s.auction.currentBidderId, { type: 'auction_pass' }).state;
    expect(s.auction).toMatchObject({ kind: 'property', spaceIndex: 5 });
    expect(passAll(s).state.pendingAuctions).toEqual([]);
  });

  it('passes the turn on when the leaver was the player to move, so the game cannot get stuck', () => {
    const { state, ann, bob } = houseAuction();
    const done = passAll(leave(state, ann).state);
    expect(done.offered).toEqual(BROWN);
    expect(done.state.phase).toBe('awaiting_roll');
    expect(current(done.state)).toBe(bob);
    expect(availableActions(done.state, bob)).toContain('roll_dice');
  });

  it('auctions the space the leaver was still deciding whether to buy', () => {
    const g = startedGameN(3);
    const [ann, bob, cy] = g.ids as [string, string, string];
    let s = own(own(g.state, bob, BROWN), cy, LIGHT_BLUE);
    s = { ...setPlayer(s, ann, { position: 39 }), phase: 'awaiting_buy_decision', bank: { houses: 1, hotels: 12 } };
    s = act(s, bob, { type: 'build', spaceIndex: 1 }).state;
    const done = passAll(leave(s, ann).state);
    expect(done.offered).toEqual([39]);
    expect(current(done.state)).toBe(bob);
    expect(done.state.phase).toBe('awaiting_roll');
  });

  it('carries on when the leaver was the debtor the game was waiting for', () => {
    const debt = { creditorId: null, amount: 9999, reason: 'test', payees: null, kind: 'other' as const, spaceIndex: null, inherited: null };
    const g = startedGameN(3);
    const [ann, bob, cy] = g.ids as [string, string, string];
    let s = own(own(g.state, ann, BROWN), bob, LIGHT_BLUE);
    s = { ...s, phase: 'resolving_debt', debts: [{ ...debt, debtorId: cy }], bank: { houses: 1, hotels: 12 } };
    s = act(s, ann, { type: 'build', spaceIndex: 1 }).state;
    const done = passAll(leave(s, cy).state);
    expect(done.state.phase).toBe('awaiting_end_turn');
    expect(availableActions(done.state, ann)).toContain('end_turn');
  });
});

describe('the house on offer at auction', () => {
  it('cannot be taken by a hotel sale, so the bank never goes below zero', () => {
    const g = startedGameN(3);
    const [ann, bob, cy] = g.ids as [string, string, string];
    let s = own(own(own(g.state, ann, BROWN), bob, LIGHT_BLUE), cy, [11, 13, 14]);
    s = build(s, [11, 13, 14], [5, 5, 5]);
    s = { ...s, bank: { houses: 1, hotels: 9 } };
    s = act(s, ann, { type: 'build', spaceIndex: 1 }).state;
    s = act(s, cy, { type: 'sell_building', spaceIndex: 11 }).state;
    expect(s.bank.houses).toBe(1);
    expect(levels(s, [11, 13, 14])).toEqual([0, 0, 0]);
    s = act(s, bob, { type: 'auction_bid', amount: 10 }).state;
    s = act(s, ann, { type: 'auction_pass' }).state;
    expect(s.bank.houses).toBe(0);
    expect(s.players.find((p) => p.id === bob)!.buildingCredits.houses).toBe(1);
  });
});

describe('selling a hotel in a house shortage keeps the set even', () => {
  const sell = (counts: number[], houses: number) => {
    const g = startedGameN(2);
    const ann = g.ids[0]!;
    let s = build(own(g.state, ann, LIGHT_BLUE), LIGHT_BLUE, counts);
    s = { ...s, bank: { houses, hotels: 6 } };
    const before = s.players[0]!.cash;
    const after = act(s, ann, { type: 'sell_building', spaceIndex: 6 }).state;
    return { levels: levels(after, LIGHT_BLUE), refund: after.players[0]!.cash - before, bank: after.bank };
  };

  it.each([
    [[5, 5, 5], 0, [0, 0, 0], 375, { houses: 0, hotels: 9 }],
    [[5, 5, 5], 3, [1, 1, 1], 300, { houses: 0, hotels: 9 }],
    [[5, 4, 4], 0, [2, 3, 3], 125, { houses: 0, hotels: 7 }],
    [[5, 4, 4], 3, [3, 4, 4], 50, { houses: 0, hotels: 7 }],
    [[5, 5, 5], 4, [4, 5, 5], 25, { houses: 0, hotels: 7 }],
  ])('%j with %i houses in the bank becomes %j', (counts, houses, expected, refund, bank) => {
    expect(sell(counts, houses)).toEqual({ levels: expected, refund, bank });
  });
});

describe('open trade offers', () => {
  const offer = (to: string): Action => ({
    type: 'propose_trade',
    toPlayerId: to,
    give: { cash: 1, properties: [], jailCards: [] },
    receive: { cash: 0, properties: [], jailCards: [] },
  });

  it('are capped for each player, and the action is no longer offered at the cap', () => {
    const g = startedGameN(2);
    const [ann, bob] = g.ids as [string, string];
    let s = g.state;
    for (let i = 0; i < MAX_OPEN_TRADES; i++) s = act(s, ann, offer(bob)).state;
    expect(() => act(s, ann, offer(bob))).toThrowError(/waiting for an answer/);
    expect(availableActions(s, ann)).not.toContain('propose_trade');
    expect(availableActions(s, bob)).toContain('propose_trade');
    s = act(s, ann, { type: 'cancel_trade', tradeId: s.trades[0]!.id }).state;
    expect(act(s, ann, offer(bob)).state.trades).toHaveLength(MAX_OPEN_TRADES);
  });
});
