import { describe, expect, it } from 'vitest';
import { actionTargets, applyAction, availableActions, type Action, type GameState } from '../../src/engine/index.js';
import { BOARD, mortgageValue } from '../../src/engine/data/board.js';
import { unmortgageCost } from '../../src/engine/rules/mortgage.js';
import { calculateRent } from '../../src/engine/rules/rent.js';
import { setPlayer, setProperty, startedGame } from '../helpers.js';

const BROWN = [1, 3];
const own = (s: GameState, id: string, spaces: number[]) => spaces.reduce((acc, i) => setProperty(acc, i, { ownerId: id }), s);
const act = (s: GameState, id: string, a: Action) => applyAction(s, id, a);
const cash = (s: GameState, id: string) => s.players.find((p) => p.id === id)!.cash;
const prop = (s: GameState, i: number) => s.properties.find((p) => p.spaceIndex === i)!;
const build = (s: GameState, id: string, i: number) => act(s, id, { type: 'build', spaceIndex: i }).state;

describe('mortgages', () => {
  it('pays half the price and marks the property mortgaged', () => {
    const g = startedGame();
    const s = own(g.state, g.ann, [3]);
    const r = act(s, g.ann, { type: 'mortgage_property', spaceIndex: 3 });
    expect(cash(r.state, g.ann)).toBe(1530);
    expect(prop(r.state, 3).mortgaged).toBe(true);
    expect(r.events[0]).toMatchObject({ type: 'property_mortgaged', amount: 30 });
  });

  it('rejects mortgaging twice, someone else\'s property, or a non-property', () => {
    const g = startedGame();
    const s = own(g.state, g.bob, [3]);
    expect(() => act(s, g.ann, { type: 'mortgage_property', spaceIndex: 3 })).toThrowError(/do not own/);
    expect(() => act(s, g.ann, { type: 'mortgage_property', spaceIndex: 0 })).toThrowError(/not a property/);
    const mine = setProperty(own(g.state, g.ann, [3]), 3, { mortgaged: true });
    expect(() => act(mine, g.ann, { type: 'mortgage_property', spaceIndex: 3 })).toThrowError(/already mortgaged/);
  });

  it('cannot mortgage while any street in the colour group has buildings', () => {
    const g = startedGame();
    const s = build(own(g.state, g.ann, BROWN), g.ann, 1);
    expect(() => act(s, g.ann, { type: 'mortgage_property', spaceIndex: 3 })).toThrowError(/Sell all buildings/);
    const sold = act(s, g.ann, { type: 'sell_building', spaceIndex: 1 }).state;
    expect(act(sold, g.ann, { type: 'mortgage_property', spaceIndex: 3 }).state.properties.find((p) => p.spaceIndex === 3)!.mortgaged).toBe(true);
  });

  it('unmortgaging costs the mortgage value plus 10%, rounded up', () => {
    const baltic = BOARD[3] as Extract<(typeof BOARD)[number], { kind: 'street' }>;
    const electric = BOARD[12] as Extract<(typeof BOARD)[number], { kind: 'utility' }>;
    expect(unmortgageCost(baltic)).toBe(33);
    expect(mortgageValue(electric)).toBe(75);
    expect(unmortgageCost(electric)).toBe(83); // 82.5 rounded up
    const g = startedGame();
    const s = setProperty(own(g.state, g.ann, [3]), 3, { mortgaged: true });
    const r = act(s, g.ann, { type: 'unmortgage_property', spaceIndex: 3 });
    expect(cash(r.state, g.ann)).toBe(1467);
    expect(prop(r.state, 3).mortgaged).toBe(false);
  });

  it('rejects unmortgaging an unmortgaged property or without enough cash', () => {
    const g = startedGame();
    const s = own(g.state, g.ann, [3]);
    expect(() => act(s, g.ann, { type: 'unmortgage_property', spaceIndex: 3 })).toThrowError(/not mortgaged/);
    const poor = setPlayer(setProperty(s, 3, { mortgaged: true }), g.ann, { cash: 10 });
    expect(() => act(poor, g.ann, { type: 'unmortgage_property', spaceIndex: 3 })).toThrowError(/costs \$33/);
  });
});

describe('when management is allowed', () => {
  it('works at the end of a turn, for any player, but not building mid-auction', () => {
    const g = startedGame();
    const s = own(g.state, g.ann, [3]);
    expect(act({ ...s, phase: 'awaiting_end_turn' }, g.ann, { type: 'mortgage_property', spaceIndex: 3 }).state.phase).toBe('awaiting_end_turn');
    // Bob may manage at any time, but he cannot mortgage what he does not own.
    expect(() => act(s, g.bob, { type: 'mortgage_property', spaceIndex: 3 })).toThrowError(/do not own/);
    // Ann owns a set and may mortgage on someone else's turn, mid-purchase.
    const set = own(g.state, g.bob, BROWN);
    expect(cash(act(set, g.bob, { type: 'mortgage_property', spaceIndex: 1 }).state, g.bob)).toBe(1530);
    expect(() => act({ ...set, phase: 'auction' as const }, g.bob, { type: 'build', spaceIndex: 1 })).toThrowError(/auction/i);
  });

  it('lets a player in debt raise cash (mortgage, sell) but not spend it', () => {
    const g = startedGame();
    const debt = { debtorId: g.ann, creditorId: g.bob, amount: 9999, reason: 'rent', payees: null, kind: 'rent' as const, spaceIndex: null, inherited: null };
    const s = { ...own(g.state, g.ann, BROWN), phase: 'resolving_debt' as const, debts: [debt] };
    expect(availableActions(s, g.ann)).toEqual(['declare_bankruptcy', 'mortgage_property', 'propose_trade', 'leave_game']);
    expect(() => act(s, g.ann, { type: 'build', spaceIndex: 1 })).toThrowError(/debt/i);
    expect(cash(act(s, g.ann, { type: 'mortgage_property', spaceIndex: 1 }).state, g.ann)).toBe(1530);
  });

  it('reports available actions and their target spaces', () => {
    const g = startedGame();
    expect(availableActions(g.state, g.ann)).toEqual(['roll_dice', 'propose_trade', 'leave_game']);
    const s = own(g.state, g.ann, BROWN);
    expect(availableActions(s, g.ann)).toEqual(['roll_dice', 'mortgage_property', 'build', 'propose_trade', 'leave_game']);
    expect(actionTargets(s, g.ann)).toEqual({ mortgage_property: [1, 3], build: [1, 3] });
    expect(actionTargets(s, g.bob)).toEqual({});
  });
});

describe('building', () => {
  it('builds a house, charges the cost and takes it from the bank', () => {
    const g = startedGame();
    const r = act(own(g.state, g.ann, BROWN), g.ann, { type: 'build', spaceIndex: 1 });
    expect(cash(r.state, g.ann)).toBe(1450);
    expect(prop(r.state, 1).buildings).toBe(1);
    expect(r.state.bank).toEqual({ houses: 31, hotels: 12 });
  });

  it('requires the full colour set, and no mortgages in it', () => {
    const g = startedGame();
    expect(() => act(own(g.state, g.ann, [1]), g.ann, { type: 'build', spaceIndex: 1 })).toThrowError(/every street/);
    const mortgaged = setProperty(own(g.state, g.ann, BROWN), 3, { mortgaged: true });
    expect(() => act(mortgaged, g.ann, { type: 'build', spaceIndex: 1 })).toThrowError(/mortgaged/);
  });

  it('rejects building on railroads and utilities', () => {
    const g = startedGame();
    expect(() => act(own(g.state, g.ann, [5]), g.ann, { type: 'build', spaceIndex: 5 })).toThrowError(/Only streets/);
  });

  it('enforces even building', () => {
    const g = startedGame();
    let s = build(own(g.state, g.ann, BROWN), g.ann, 1);
    expect(() => act(s, g.ann, { type: 'build', spaceIndex: 1 })).toThrowError(/evenly/);
    s = build(s, g.ann, 3);
    expect(prop(build(s, g.ann, 1), 1).buildings).toBe(2);
  });

  it('upgrades to a hotel, returning four houses to the bank', () => {
    const g = startedGame();
    let s = own(setPlayer(g.state, g.ann, { cash: 5000 }), g.ann, BROWN);
    for (let i = 0; i < 4; i++) s = build(build(s, g.ann, 1), g.ann, 3);
    expect(s.bank).toEqual({ houses: 24, hotels: 12 });
    s = build(s, g.ann, 1);
    expect(prop(s, 1).buildings).toBe(5);
    expect(s.bank).toEqual({ houses: 28, hotels: 11 });
    expect(() => build(s, g.ann, 1)).toThrowError(/already has a hotel/);
  });

  it('fails when the bank has run out, or the player is short of cash', () => {
    const g = startedGame();
    const s = own(g.state, g.ann, BROWN);
    expect(() => build({ ...s, bank: { houses: 0, hotels: 12 } }, g.ann, 1)).toThrowError(/no houses left/);
    expect(() => build(setPlayer(s, g.ann, { cash: 49 }), g.ann, 1)).toThrowError(/costs \$50/);
    let rich = own(setPlayer(g.state, g.ann, { cash: 5000 }), g.ann, BROWN);
    for (let i = 0; i < 4; i++) rich = build(build(rich, g.ann, 1), g.ann, 3);
    expect(() => build({ ...rich, bank: { houses: 10, hotels: 0 } }, g.ann, 1)).toThrowError(/no hotels left/);
  });

  it('raises rent', () => {
    const g = startedGame();
    const s = build(own(g.state, g.ann, BROWN), g.ann, 1);
    expect(calculateRent(s, BOARD[1] as never, 0)).toBe(10); // one house on Mediterranean
    expect(calculateRent(s, BOARD[3] as never, 0)).toBe(8); // Baltic stays at doubled base rent
  });
});

describe('selling buildings', () => {
  const withHouses = (counts: [number, number], extra: Partial<GameState> = {}) => {
    const g = startedGame();
    let s: GameState = own(g.state, g.ann, BROWN);
    s = setProperty(setProperty(s, 1, { buildings: counts[0] }), 3, { buildings: counts[1] });
    return { ...g, state: { ...s, ...extra } };
  };

  it('refunds half the cost and returns the house to the bank', () => {
    const { state, ann } = withHouses([1, 1], { bank: { houses: 30, hotels: 12 } });
    const r = act(state, ann, { type: 'sell_building', spaceIndex: 1 });
    expect(cash(r.state, ann)).toBe(1525);
    expect(prop(r.state, 1).buildings).toBe(0);
    expect(r.state.bank.houses).toBe(31);
  });

  it('enforces even selling and rejects selling nothing', () => {
    const { state, ann } = withHouses([2, 1]);
    expect(() => act(state, ann, { type: 'sell_building', spaceIndex: 3 })).toThrowError(/evenly/);
    const none = withHouses([0, 0]);
    expect(() => act(none.state, none.ann, { type: 'sell_building', spaceIndex: 1 })).toThrowError(/no buildings/);
  });

  it('turns a hotel back into four houses when the bank has them', () => {
    const { state, ann } = withHouses([5, 5], { bank: { houses: 10, hotels: 10 } });
    const r = act(state, ann, { type: 'sell_building', spaceIndex: 1 });
    expect(prop(r.state, 1).buildings).toBe(4);
    expect(cash(r.state, ann)).toBe(1525);
    expect(r.state.bank).toEqual({ houses: 6, hotels: 11 });
  });

  it('levels the whole set when the bank is short of houses', () => {
    const { state, ann } = withHouses([5, 5], { bank: { houses: 2, hotels: 10 } });
    const r = act(state, ann, { type: 'sell_building', spaceIndex: 1 });
    expect([prop(r.state, 1).buildings, prop(r.state, 3).buildings]).toEqual([1, 1]);
    expect(cash(r.state, ann)).toBe(1500 + 25 * 8); // both hotels, less the two houses placed
    expect(r.state.bank).toEqual({ houses: 0, hotels: 12 });
    expect(r.events).toMatchObject([
      { type: 'building_sold', spaceIndex: 1, buildings: 1, refund: 100 },
      { type: 'building_sold', spaceIndex: 3, buildings: 1, refund: 100 },
    ]);
  });
});
