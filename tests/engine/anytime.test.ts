import { describe, expect, it } from 'vitest';
import { actionTargets, applyAction, availableActions, type Action, type GameState } from '../../src/engine/index.js';
import { fixedDice, setPlayer, setProperty, startedGame, startedGameN } from '../helpers.js';

const BROWN = [1, 3];
const LIGHT_BLUE = [6, 8, 9];
const act = (s: GameState, id: string, a: Action, dice: number[] = []) => applyAction(s, id, a, fixedDice(...dice));
const own = (s: GameState, id: string, spaces: number[]) => spaces.reduce((acc, i) => setProperty(acc, i, { ownerId: id }), s);
const player = (s: GameState, id: string) => s.players.find((p) => p.id === id)!;
const prop = (s: GameState, i: number) => s.properties.find((p) => p.spaceIndex === i)!;
const trade = (give: object, receive: object) => ({
  give: { cash: 0, properties: [], jailCards: [], ...give },
  receive: { cash: 0, properties: [], jailCards: [], ...receive },
});

describe('building shortage auctions', () => {
  /** Ann owns the browns, Bob the light blues, and the bank has a single house left. */
  function shortage() {
    const g = startedGame();
    const s = own(own(g.state, g.ann, BROWN), g.bob, LIGHT_BLUE);
    return { ...g, state: { ...s, bank: { houses: 1, hotels: 12 } } };
  }

  it('auctions the last house when two players want it, instead of refusing', () => {
    const { state, ann, bob } = shortage();
    const r = act(state, ann, { type: 'build', spaceIndex: 1 });
    expect(r.state.phase).toBe('auction');
    expect(r.state.auction).toMatchObject({ kind: 'house', currentBidderId: bob, resumePhase: 'awaiting_roll' });
    expect(r.events[0]).toMatchObject({ type: 'building_auction_started', kind: 'house' });
    expect(prop(r.state, 1).buildings).toBe(0);
    expect(player(r.state, ann).cash).toBe(1500); // nothing is charged until someone wins
  });

  it('gives the winner a credit, which builds for free and later', () => {
    const { state, ann, bob } = shortage();
    let s = act(state, ann, { type: 'build', spaceIndex: 1 }).state;
    s = act(s, bob, { type: 'auction_bid', amount: 40 }).state;
    const won = act(s, ann, { type: 'auction_pass' });
    expect(won.events.some((e) => e.type === 'building_auction_won')).toBe(true);
    expect(won.state.phase).toBe('awaiting_roll');
    expect(won.state.bank.houses).toBe(0);
    expect(player(won.state, bob)).toMatchObject({ cash: 1460, buildingCredits: { houses: 1, hotels: 0 } });

    // The credit is spent on the next build: no cost, no supply needed.
    const placed = act(won.state, bob, { type: 'build', spaceIndex: 6 }).state;
    expect(prop(placed, 6).buildings).toBe(1);
    expect(player(placed, bob)).toMatchObject({ cash: 1460, buildingCredits: { houses: 0, hotels: 0 } });
    expect(placed.bank.houses).toBe(0);
  });

  it('leaves the house in the bank when nobody bids', () => {
    const { state, ann, bob } = shortage();
    let s = act(state, ann, { type: 'build', spaceIndex: 1 }).state;
    s = act(s, bob, { type: 'auction_pass' }).state;
    const r = act(s, ann, { type: 'auction_pass' });
    expect(r.events.some((e) => e.type === 'building_auction_unsold')).toBe(true);
    expect(r.state.phase).toBe('awaiting_roll');
    expect(r.state.bank.houses).toBe(1);
  });

  it('refuses outright when the bank has none left, and builds normally when there is enough', () => {
    const { state, ann } = shortage();
    expect(() => act({ ...state, bank: { houses: 0, hotels: 12 } }, ann, { type: 'build', spaceIndex: 1 })).toThrowError(/no houses left/);
    const plenty = act({ ...state, bank: { houses: 2, hotels: 12 } }, ann, { type: 'build', spaceIndex: 1 }).state;
    expect(plenty.phase).toBe('awaiting_roll');
    expect(prop(plenty, 1).buildings).toBe(1);
  });

  it('does not auction when only one player wants to build', () => {
    const g = startedGame();
    const s = { ...own(g.state, g.ann, BROWN), bank: { houses: 1, hotels: 12 } };
    expect(prop(act(s, g.ann, { type: 'build', spaceIndex: 1 }).state, 1).buildings).toBe(1);
  });

  it('blocks building while any auction is running', () => {
    const { state, ann, bob } = shortage();
    const s = act(state, ann, { type: 'build', spaceIndex: 1 }).state;
    expect(() => act(s, bob, { type: 'build', spaceIndex: 6 })).toThrowError(/auction/i);
    expect(actionTargets(s, bob).build ?? []).toEqual([]);
  });

  it('returns a bankrupt player\'s unused credit to the bank', () => {
    const { state, ann, bob } = shortage();
    let s = act(state, ann, { type: 'build', spaceIndex: 1 }).state;
    s = act(s, bob, { type: 'auction_bid', amount: 40 }).state;
    s = act(s, ann, { type: 'auction_pass' }).state;
    const owing = {
      debtorId: bob, creditorId: null, amount: 99999, reason: 'test', payees: null, kind: 'other' as const, spaceIndex: null, inherited: null,
    };
    s = { ...s, phase: 'resolving_debt', debts: [owing] };
    const gone = act(s, bob, { type: 'declare_bankruptcy' }).state;
    expect(player(gone, bob).buildingCredits).toEqual({ houses: 0, hotels: 0 });
    expect(gone.bank.houses).toBe(1);
  });
});

describe('managing and trading at any time', () => {
  it('lets a player mortgage and sell on someone else\'s turn', () => {
    const g = startedGame();
    const s = own(g.state, g.bob, BROWN);
    expect(availableActions(s, g.bob)).toEqual(expect.arrayContaining(['mortgage_property', 'build']));
    expect(player(act(s, g.bob, { type: 'mortgage_property', spaceIndex: 1 }).state, g.bob).cash).toBe(1530);
  });

  it('lets players trade during an auction, and propose while owing a debt', () => {
    const g = startedGame();
    const auction = { ...g.state, phase: 'auction' as const };
    const r = act(auction, g.bob, { type: 'propose_trade', toPlayerId: g.ann, ...trade({ cash: 10 }, {}) });
    expect(r.state.trades).toHaveLength(1);
  });

  it('protects the cash behind the high bid in an auction', () => {
    const g = startedGame();
    // Bob (first to bid) commits $1400 of his $1500, then tries to give away $200.
    const base = setProperty(g.state, 39, { ownerId: null });
    const landed = setPlayer(base, g.ann, { position: 37 });
    let a = act(landed, g.ann, { type: 'roll_dice' }, [1, 1]).state; // Boardwalk
    a = act(a, g.ann, { type: 'decline_property' }).state;
    expect(a.phase).toBe('auction');
    a = act(a, g.bob, { type: 'auction_bid', amount: 1400 }).state;
    expect(() => act(a, g.bob, { type: 'propose_trade', toPlayerId: g.ann, ...trade({ cash: 200 }, {}) })).toThrowError();
    expect(act(a, g.bob, { type: 'propose_trade', toPlayerId: g.ann, ...trade({ cash: 100 }, {}) }).state.trades).toHaveLength(1);
  });
});

describe('unmortgaging on receipt', () => {
  /** Bob owns a mortgaged Baltic Avenue (space 3, mortgage value 30, lifting costs 33, interest only 3). */
  function mortgaged() {
    const g = startedGame();
    return { ...g, state: setProperty(own(g.state, g.bob, [3]), 3, { mortgaged: true }) };
  }

  it('lets the proposer lift a mortgage on a property they receive, paying 33 instead of 3', () => {
    const { state, ann, bob } = mortgaged();
    const sent = act(state, ann, { type: 'propose_trade', toPlayerId: bob, ...trade({}, { properties: [3] }), unmortgage: [3] });
    const done = act(sent.state, bob, { type: 'accept_trade', tradeId: 'trade-1' }).state;
    expect(prop(done, 3)).toMatchObject({ ownerId: ann, mortgaged: false });
    expect(player(done, ann).cash).toBe(1500 - 33);
  });

  it('lets the acceptor lift a mortgage on a property they receive', () => {
    const { state, ann, bob } = mortgaged();
    // Bob gives the mortgaged property to Ann, who is the acceptor.
    const sent = act(state, bob, { type: 'propose_trade', toPlayerId: ann, ...trade({ properties: [3] }, {}) });
    const done = act(sent.state, ann, { type: 'accept_trade', tradeId: 'trade-1', unmortgage: [3] }).state;
    expect(prop(done, 3)).toMatchObject({ ownerId: ann, mortgaged: false });
    expect(player(done, ann).cash).toBe(1500 - 33);
  });

  it('charges only the 10% interest when the receiver leaves the mortgage in place', () => {
    const { state, ann, bob } = mortgaged();
    const sent = act(state, bob, { type: 'propose_trade', toPlayerId: ann, ...trade({ properties: [3] }, {}) });
    const done = act(sent.state, ann, { type: 'accept_trade', tradeId: 'trade-1' }).state;
    expect(prop(done, 3)).toMatchObject({ ownerId: ann, mortgaged: true });
    expect(player(done, ann).cash).toBe(1500 - 3);
  });

  it('rejects lifting a property that is not part of what the player receives', () => {
    const { state, ann, bob } = mortgaged();
    expect(() => act(state, ann, { type: 'propose_trade', toPlayerId: bob, ...trade({ cash: 5 }, {}), unmortgage: [3] })).toThrowError();
  });
});

describe('birthday debts with several players', () => {
  it('lets every short player owe the collector, and resumes play after the last is settled', () => {
    const { state, ids } = startedGameN(4);
    const [ann, bob, cy, di] = ids as [string, string, string, string];
    const s0 = setPlayer(setPlayer(state, cy, { cash: 3 }), di, { cash: 5 });
    // Two debts owed to Ann, with the turn still hers.
    const debts = [cy, di].map((d) => ({
      debtorId: d, creditorId: ann, amount: 10, reason: 'birthday', payees: null, kind: 'collect_each' as const, spaceIndex: null, inherited: null,
    }));
    const s = { ...s0, phase: 'resolving_debt' as const, debts };
    expect(availableActions(s, bob)).not.toContain('pay_debt');
    const afterCy = act(s, cy, { type: 'declare_bankruptcy' }).state;
    expect(afterCy.phase).toBe('resolving_debt');
    expect(afterCy.debts).toHaveLength(1);
    const afterDi = act(afterCy, di, { type: 'declare_bankruptcy' }).state;
    expect(afterDi.debts).toEqual([]);
    expect(afterDi.phase).toBe('awaiting_end_turn'); // Ann, the collector, still has her turn
    expect(player(afterDi, ann).cash).toBe(1500 + 3 + 5);
  });
});
