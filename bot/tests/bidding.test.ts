import { describe, expect, it } from 'vitest';
import { auctionBid, interests, RESERVE, STEP, WORTH } from '../src/bidding.js';
import { decide } from '../src/decide.js';
import type { Auction, GameState, GameView, Player } from '../src/types.js';

const ME = 'me';
const ANN = 'ann';
const BOB = 'bob';

const player = (id: string, cash = 1500, extra: Partial<Player> = {}): Player => ({ id, name: id, cash, position: 0, inJail: false, getOutOfJailCards: 0, bankrupt: false, left: false, ...extra });

/**
 * A game in an auction for `space`. `owned` says who owns which spaces ({ me: [1], ann: [6, 8] }), and the
 * rest belong to the bank.
 */
function game(space: number | null, owned: Record<string, number[]>, { cash = 1500, highBid = 0, highBidder = null as string | null, kind = 'property' as Auction['kind'], players = [player(ME, cash), player(ANN), player(BOB)] } = {}): GameState {
  const ownerOf = (i: number) => Object.entries(owned).find(([, spaces]) => spaces.includes(i))?.[0] ?? null;
  const everyOwnable = [1, 3, 5, 6, 8, 9, 11, 12, 13, 14, 15, 16, 18, 19, 21, 23, 24, 25, 26, 27, 28, 29, 31, 32, 34, 35, 37, 39];
  return {
    id: 'g', phase: 'auction', players, currentPlayerIndex: 0, debts: [], trades: [], winnerId: null, placements: [], eventSeq: 1,
    properties: everyOwnable.map((i) => ({ spaceIndex: i, ownerId: ownerOf(i), mortgaged: false, buildings: 0 })),
    auction: { kind, spaceIndex: space, currentBidderId: ME, highBid, highBidderId: highBidder },
  };
}

const bid = (state: GameState) => auctionBid(state, ME);

describe('why the bot wants a property', () => {
  it('completes a set: it owns every other space in the group', () => {
    expect(interests(game(3, { [ME]: [1] }), ME, 3)).toEqual(['completes']);
    expect(interests(game(9, { [ME]: [6, 8] }), ME, 9)).toEqual(['completes']);
    expect(interests(game(25, { [ME]: [5, 15, 35] }), ME, 25)).toEqual(['completes']); // a railroad set counts too
  });

  it('grows a set: it owns some of the group but not all the rest', () => {
    expect(interests(game(9, { [ME]: [6] }), ME, 9)).toEqual(['grows']);
    expect(interests(game(25, { [ME]: [5] }), ME, 25)).toEqual(['grows']);
    expect(interests(game(12, { [ME]: [] }), ME, 12)).toEqual([]); // owning nothing in the group is not "growing"
  });

  it('blocks a rival: one other player holds every other space in the group', () => {
    expect(interests(game(3, { [ANN]: [1] }), ME, 3)).toEqual(['blocks']);
    expect(interests(game(9, { [ANN]: [6, 8] }), ME, 9)).toEqual(['blocks']);
    expect(interests(game(39, { [BOB]: [37] }), ME, 39)).toEqual(['blocks']);
  });

  it('does not block when the rival is not close to a full set, or the rest is split between players', () => {
    expect(interests(game(9, { [ANN]: [6] }), ME, 9)).toEqual([]); // Ann has one of the other two
    expect(interests(game(9, { [ANN]: [6], [BOB]: [8] }), ME, 9)).toEqual([]);
  });

  it('does not block for a player who is out of the game', () => {
    const players = [player(ME), player(ANN, 0, { bankrupt: true }), player(BOB)];
    expect(interests(game(3, { [ANN]: [1] }, { players }), ME, 3)).toEqual([]);
  });

  it('has no interest in a property that has nothing to do with its sets, or in a space that cannot be owned', () => {
    expect(interests(game(3, { [ME]: [6] }), ME, 3)).toEqual([]);
    expect(interests(game(3, {}), ME, 3)).toEqual([]);
    expect(interests(game(3, {}), ME, 4)).toEqual([]); // Income Tax
  });

  it('has at most one reason at a time: completing, blocking and growing exclude each other', () => {
    // Light blue is Oriental (6), Vermont (8) and Connecticut (9). Sharing the other two spaces with a rival
    // means nobody is one space from the set, so a property that merely adds to mine is only "growing".
    expect(interests(game(9, { [ME]: [6], [ANN]: [8] }), ME, 9)).toEqual(['grows']);
  });
});

describe('what the bot bids', () => {
  it('passes on a property it has no use for', () => {
    expect(bid(game(3, {}))).toBeNull();
    expect(bid(game(9, { [ME]: [1], [ANN]: [8] }))).toBeNull();
  });

  it('opens for a property that completes its set, rising by STEP at a time', () => {
    const g = (highBid: number) => game(3, { [ME]: [1] }, { highBid, highBidder: ANN });
    expect(bid(g(0))).toBe(STEP);
    expect(bid(g(40))).toBe(40 + STEP);
  });

  it('pays up to 1.5 times the price to complete a set, and not a dollar more', () => {
    const limit = Math.floor(60 * WORTH.completes); // Baltic Avenue, $60
    expect(limit).toBe(90);
    const g = (highBid: number) => game(3, { [ME]: [1] }, { highBid, highBidder: ANN });
    expect(bid(g(limit - 1))).toBe(limit); // the last bid is capped at the limit, not highBid + STEP
    expect(bid(g(limit))).toBeNull(); // at the limit it lets the property go
  });

  it('pays up to 1.25 times the price to stop a rival, and the list price to grow a set', () => {
    expect(Math.floor(60 * WORTH.blocks)).toBe(75);
    expect(bid(game(3, { [ANN]: [1] }, { highBid: 74, highBidder: BOB }))).toBe(75);
    expect(bid(game(3, { [ANN]: [1] }, { highBid: 75, highBidder: BOB }))).toBeNull();
    expect(bid(game(9, { [ME]: [6] }, { highBid: 119, highBidder: ANN }))).toBe(120); // Connecticut, $120
    expect(bid(game(9, { [ME]: [6] }, { highBid: 120, highBidder: ANN }))).toBeNull();
  });

  it('scales the limit with the price: Boardwalk ($400) is worth up to $500 to stop Ann taking the set', () => {
    expect(bid(game(39, { [ANN]: [37] }, { highBid: 499, highBidder: BOB }))).toBe(500);
    expect(bid(game(39, { [ANN]: [37] }, { highBid: 500, highBidder: BOB }))).toBeNull();
  });

  it('never spends below its cash reserve', () => {
    // 150 cash leaves 50 above the reserve, so a $60 completing property is bid for only up to $50.
    const g = (highBid: number) => game(3, { [ME]: [1] }, { cash: 150, highBid, highBidder: ANN });
    expect(150 - RESERVE).toBe(50);
    expect(bid(g(45))).toBe(50);
    expect(bid(g(50))).toBeNull();
  });

  it('cannot bid at all when it is down to its reserve', () => {
    expect(bid(game(3, { [ME]: [1] }, { cash: RESERVE }))).toBeNull();
  });

  it('does not bid against itself', () => {
    expect(bid(game(3, { [ME]: [1] }, { highBid: 20, highBidder: ME }))).toBeNull();
  });

  it('passes in house and hotel auctions', () => {
    expect(bid(game(null, { [ME]: [1, 3] }, { kind: 'house' }))).toBeNull();
    expect(bid(game(null, { [ME]: [1, 3] }, { kind: 'hotel' }))).toBeNull();
  });
});

describe('in the policy', () => {
  const view = (state: GameState, actions: GameView['availableActions'][string]): GameView => ({ state, availableActions: { [ME]: actions }, actionTargets: { [ME]: {} } });

  it('bids when it wants the property and the engine lets it', () => {
    expect(decide(view(game(3, { [ME]: [1] }), ['auction_bid', 'auction_pass']), ME)).toEqual({ type: 'bid', amount: STEP });
  });

  it('passes when it wants the property but the engine offers no bid (it cannot afford one)', () => {
    expect(decide(view(game(3, { [ME]: [1] }), ['auction_pass']), ME)).toEqual({ type: 'pass_auction' });
  });

  it('passes on a property it has no use for', () => {
    expect(decide(view(game(3, {}), ['auction_bid', 'auction_pass']), ME)).toEqual({ type: 'pass_auction' });
  });

  it('waits when it is not its turn to bid', () => {
    expect(decide(view(game(3, { [ME]: [1] }), []), ME)).toBeNull();
  });
});
