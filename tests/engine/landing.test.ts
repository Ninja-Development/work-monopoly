import { describe, expect, it } from 'vitest';
import { applyAction, availableActions, EngineError } from '../../src/engine/index.js';
import { calculateRent } from '../../src/engine/rules/rent.js';
import { BOARD } from '../../src/engine/data/board.js';
import { fixedDice, quietChest, setPlayer, setProperty, startedGame } from '../helpers.js';

const roll = (s: ReturnType<typeof startedGame>['state'], id: string, ...dice: number[]) =>
  applyAction(s, id, { type: 'roll_dice' }, fixedDice(...dice));
const player = (s: ReturnType<typeof startedGame>['state'], id: string) => s.players.find((p) => p.id === id)!;

describe('movement', () => {
  it('moves by the dice total and offers to buy an unowned property', () => {
    const { state, ann } = startedGame();
    const r = roll(state, ann, 1, 2); // -> space 3 Baltic
    expect(player(r.state, ann).position).toBe(3);
    expect(r.state.phase).toBe('awaiting_buy_decision');
    expect(availableActions(r.state, ann)).toEqual(['buy_property', 'decline_property', 'propose_trade', 'leave_game']);
  });

  it('pays $200 when passing Go and when landing exactly on Go', () => {
    const { state, ann } = startedGame();
    const passed = roll(setPlayer(state, ann, { position: 38 }), ann, 2, 3); // -> 3
    expect(player(passed.state, ann).cash).toBe(1700);
    expect(passed.events.some((e) => e.type === 'passed_go')).toBe(true);
    const onGo = roll(setPlayer(state, ann, { position: 36 }), ann, 1, 3); // -> 0
    expect(player(onGo.state, ann).cash).toBe(1700);
  });
});

describe('buying', () => {
  it('buys the property and moves to end of turn', () => {
    const { state, ann } = startedGame();
    const r = applyAction(roll(state, ann, 1, 2).state, ann, { type: 'buy_property' });
    expect(player(r.state, ann).cash).toBe(1440);
    expect(r.state.properties.find((p) => p.spaceIndex === 3)!.ownerId).toBe(ann);
    expect(r.state.phase).toBe('awaiting_end_turn');
  });

  it('rejects a purchase the player cannot afford', () => {
    const { state, ann } = startedGame();
    const s = setPlayer(roll(state, ann, 1, 2).state, ann, { cash: 10 });
    expect(() => applyAction(s, ann, { type: 'buy_property' })).toThrowError(EngineError);
  });

  it('declining with auctions off just moves on', () => {
    const { state, ann } = startedGame({ auctionsEnabled: false });
    const r = applyAction(roll(state, ann, 1, 2).state, ann, { type: 'decline_property' });
    expect(r.state.phase).toBe('awaiting_end_turn');
  });
});

describe('rent', () => {
  it('pays rent to the owner', () => {
    const { state, ann, bob } = startedGame();
    const s = setProperty(state, 3, { ownerId: bob });
    const r = roll(s, ann, 1, 2);
    expect(player(r.state, ann).cash).toBe(1496); // Baltic base rent 4
    expect(player(r.state, bob).cash).toBe(1504);
    expect(r.state.phase).toBe('awaiting_end_turn');
  });

  it('doubles unimproved rent on a full set, unless one is mortgaged', () => {
    const { state, bob } = startedGame();
    const baltic = BOARD[3] as Extract<(typeof BOARD)[number], { kind: 'street' }>;
    let s = setProperty(setProperty(state, 1, { ownerId: bob }), 3, { ownerId: bob });
    expect(calculateRent(s, baltic, 0)).toBe(8);
    s = setProperty(s, 1, { mortgaged: true });
    expect(calculateRent(s, baltic, 0)).toBe(4);
  });

  it('uses building rent and charges nothing on mortgaged property', () => {
    const { state, bob } = startedGame();
    const baltic = BOARD[3] as Extract<(typeof BOARD)[number], { kind: 'street' }>;
    expect(calculateRent(setProperty(state, 3, { ownerId: bob, buildings: 2 }), baltic, 0)).toBe(60);
    expect(calculateRent(setProperty(state, 3, { ownerId: bob, mortgaged: true }), baltic, 0)).toBe(0);
  });

  it('scales railroad rent with the number owned', () => {
    const { state, bob } = startedGame();
    const rr = BOARD[5] as Extract<(typeof BOARD)[number], { kind: 'railroad' }>;
    let s = state;
    [5, 15, 25].forEach((i) => (s = setProperty(s, i, { ownerId: bob })));
    expect(calculateRent(s, rr, 0)).toBe(100);
  });

  it('charges utilities 4x then 10x the dice total', () => {
    const { state, bob } = startedGame();
    const util = BOARD[12] as Extract<(typeof BOARD)[number], { kind: 'utility' }>;
    const one = setProperty(state, 12, { ownerId: bob });
    expect(calculateRent(one, util, 7)).toBe(28);
    expect(calculateRent(setProperty(one, 28, { ownerId: bob }), util, 7)).toBe(70);
  });

  it('enters resolving_debt when the player cannot pay', () => {
    const { state, ann, bob } = startedGame();
    const s = setPlayer(setProperty(state, 3, { ownerId: bob }), ann, { cash: 1 });
    const r = roll(s, ann, 1, 2);
    expect(r.state.phase).toBe('resolving_debt');
    expect(r.state.debts[0]).toMatchObject({ debtorId: ann, creditorId: bob, amount: 4 });
    expect(player(r.state, ann).cash).toBe(1);
  });
});

describe('other spaces', () => {
  it('charges tax to the bank, and feeds the Free Parking jackpot when enabled', () => {
    const { state, ann } = startedGame({ freeParkingJackpot: true });
    const r = roll(state, ann, 1, 3); // -> 4 Income Tax
    expect(player(r.state, ann).cash).toBe(1300);
    expect(r.state.freeParkingPot).toBe(200);
    const parked = roll(setPlayer({ ...r.state, phase: 'awaiting_roll' }, ann, { position: 16 }), ann, 2, 2); // -> 20
    expect(player(parked.state, ann).cash).toBe(1500);
    expect(parked.state.freeParkingPot).toBe(0);
  });

  it('Go To Jail sends the player to jail and ends the turn', () => {
    const { state, ann } = startedGame();
    const r = roll(setPlayer(state, ann, { position: 26 }), ann, 1, 3); // -> 30
    expect(player(r.state, ann)).toMatchObject({ position: 10, inJail: true });
    expect(r.state.phase).toBe('awaiting_end_turn');
    expect(r.state.extraRoll).toBe(false);
  });
});

describe('doubles', () => {
  it('grants another roll on doubles', () => {
    const { state, ann } = startedGame();
    const r = roll(quietChest(state), ann, 1, 1); // -> 2 Community Chest (a harmless card)
    expect(r.state.phase).toBe('awaiting_roll');
    expect(r.state.consecutiveDoubles).toBe(1);
  });

  it('sends the player to jail on the third consecutive double', () => {
    let { state, ann } = startedGame({ auctionsEnabled: false });
    state = roll(quietChest(state), ann, 1, 1).state; // -> 2
    state = roll(state, ann, 2, 2).state; // -> 6 buy decision
    state = applyAction(state, ann, { type: 'decline_property' }).state;
    expect(state.phase).toBe('awaiting_roll');
    const third = roll(state, ann, 3, 3);
    expect(player(third.state, ann)).toMatchObject({ position: 10, inJail: true });
    expect(third.state.phase).toBe('awaiting_end_turn');
  });
});

describe('jail', () => {
  const jailed = () => {
    const g = startedGame();
    return { ...g, state: setPlayer(g.state, g.ann, { position: 10, inJail: true }) };
  };

  it('doubles free the player, who moves but does not roll again', () => {
    const { state, ann } = jailed();
    const r = roll(state, ann, 2, 2); // -> 14
    expect(player(r.state, ann)).toMatchObject({ inJail: false, position: 14 });
    expect(r.state.phase).not.toBe('awaiting_roll');
  });

  it('a failed roll keeps the player in jail and ends the turn', () => {
    const { state, ann } = jailed();
    const r = roll(state, ann, 1, 2);
    expect(player(r.state, ann)).toMatchObject({ inJail: true, jailTurns: 1, position: 10 });
    expect(r.state.phase).toBe('awaiting_end_turn');
  });

  it('forces the $50 fine and movement after the third failed roll', () => {
    const { state, ann } = jailed();
    const r = roll(setPlayer(state, ann, { jailTurns: 2 }), ann, 1, 2); // -> 13
    expect(player(r.state, ann)).toMatchObject({ inJail: false, position: 13, cash: 1450 });
  });

  it('can pay the fine or use a card before rolling', () => {
    const { state, ann } = jailed();
    const paid = applyAction(state, ann, { type: 'pay_jail_fine' });
    expect(player(paid.state, ann)).toMatchObject({ inJail: false, cash: 1450 });
    const withCard = setPlayer(state, ann, { getOutOfJailCards: 1 });
    expect(availableActions(withCard, ann)).toContain('use_jail_card');
    const used = applyAction(withCard, ann, { type: 'use_jail_card' });
    expect(player(used.state, ann)).toMatchObject({ inJail: false, getOutOfJailCards: 0 });
  });
});
