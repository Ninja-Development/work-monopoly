import { describe, expect, it } from 'vitest';
import { applyAction, availableActions, type Action, type GameState } from '../../src/engine/index.js';
import { fixedDice, setPlayer, setProperty, startedGame, startedGameN } from '../helpers.js';

const act = (s: GameState, id: string, a: Action, dice: number[] = []) => applyAction(s, id, a, fixedDice(...dice));
const player = (s: GameState, id: string) => s.players.find((p) => p.id === id)!;
const prop = (s: GameState, i: number) => s.properties.find((p) => p.spaceIndex === i)!;
const own = (s: GameState, id: string, spaces: number[]) => spaces.reduce((acc, i) => setProperty(acc, i, { ownerId: id }), s);

/** Ann (cash 10, owns both browns) lands on Bob's Boardwalk and owes $50 rent. */
function annOwesBob() {
  const g = startedGame();
  let s = own(g.state, g.ann, [1, 3]);
  s = setProperty(s, 39, { ownerId: g.bob });
  s = setPlayer(s, g.ann, { position: 36, cash: 10 });
  const r = act(s, g.ann, { type: 'roll_dice' }, [1, 2]);
  return { ...g, state: r.state, events: r.events };
}

describe('debt', () => {
  it('enters resolving_debt and offers bankruptcy plus ways to raise cash', () => {
    const { state, ann, bob } = annOwesBob();
    expect(state.phase).toBe('resolving_debt');
    expect(state.debts[0]).toMatchObject({ debtorId: ann, creditorId: bob, amount: 50, kind: 'rent', spaceIndex: 39 });
    expect(availableActions(state, ann)).toEqual(['declare_bankruptcy', 'mortgage_property', 'propose_trade', 'leave_game']);
    // Bob is owed money, not owing it: he can manage and trade but has no debt action.
    expect(availableActions(state, bob)).toEqual(['mortgage_property', 'propose_trade', 'leave_game']);
  });

  it('cannot pay the debt without enough cash', () => {
    const { state, ann } = annOwesBob();
    expect(() => act(state, ann, { type: 'pay_debt' })).toThrowError(/not allowed/);
  });

  it('raises cash by mortgaging, then pays and carries on', () => {
    let { state, ann, bob } = annOwesBob();
    state = act(state, ann, { type: 'mortgage_property', spaceIndex: 1 }).state; // +30 -> 40
    expect(availableActions(state, ann)).not.toContain('pay_debt');
    state = act(state, ann, { type: 'mortgage_property', spaceIndex: 3 }).state; // +30 -> 70
    expect(availableActions(state, ann)).toContain('pay_debt');

    const r = act(state, ann, { type: 'pay_debt' });
    expect(r.events).toEqual([{ type: 'rent_paid', fromId: ann, toId: bob, spaceIndex: 39, amount: 50 }]);
    expect(player(r.state, ann).cash).toBe(20);
    expect(player(r.state, bob).cash).toBe(1550);
    expect(r.state.phase).toBe('awaiting_end_turn');
    expect(r.state.debts).toEqual([]);
  });

  it('keeps the extra roll if the debt came from a doubles roll', () => {
    const g = startedGame();
    let s = setProperty(g.state, 39, { ownerId: g.bob });
    s = setPlayer(s, g.ann, { position: 35, cash: 10 });
    s = own(s, g.ann, [1]);
    s = act(s, g.ann, { type: 'roll_dice' }, [2, 2]).state; // doubles -> Boardwalk, owes 50
    expect(s.phase).toBe('resolving_debt');
    s = act(s, g.ann, { type: 'mortgage_property', spaceIndex: 1 }).state;
    s = setPlayer(s, g.ann, { cash: 60 }); // fast-forward: enough cash
    expect(act(s, g.ann, { type: 'pay_debt' }).state.phase).toBe('awaiting_roll');
  });

  it('tax debt feeds the Free Parking pot once paid', () => {
    const g = startedGame({ freeParkingJackpot: true });
    let s = setPlayer(own(g.state, g.ann, [1]), g.ann, { position: 2, cash: 100 });
    s = act(s, g.ann, { type: 'roll_dice' }, [1, 1]).state; // doubles -> 4 Income Tax $200
    expect(s.debts[0]).toMatchObject({ kind: 'tax', creditorId: null, amount: 200 });
    s = act(s, g.ann, { type: 'mortgage_property', spaceIndex: 1 }).state; // +30
    s = setPlayer(s, g.ann, { cash: 250 });
    const r = act(s, g.ann, { type: 'pay_debt' });
    expect(r.state.freeParkingPot).toBe(200);
    expect(player(r.state, g.ann).cash).toBe(50);
  });

  it('a forced jail fine that cannot be paid resumes by leaving jail and moving', () => {
    const g = startedGame();
    let s = setPlayer(own(g.state, g.ann, [1]), g.ann, { position: 10, inJail: true, jailTurns: 2, cash: 10 });
    s = act(s, g.ann, { type: 'roll_dice' }, [1, 2]).state;
    expect(s.debts[0]).toMatchObject({ kind: 'jail_fine', amount: 50 });
    expect(player(s, g.ann).inJail).toBe(true);
    s = act(s, g.ann, { type: 'mortgage_property', spaceIndex: 1 }).state; // 40
    s = setPlayer(s, g.ann, { cash: 300 });
    const r = act(s, g.ann, { type: 'pay_debt' });
    expect(player(r.state, g.ann)).toMatchObject({ inJail: false, position: 13, cash: 250 });
    expect(r.state.phase).toBe('awaiting_buy_decision'); // landed on unowned States Avenue
  });

  it('a debt that resumes into another debt works too', () => {
    const g = startedGame();
    let s = setPlayer(g.state, g.ann, { position: 10, inJail: true, jailTurns: 2, cash: 49 });
    s = setProperty(s, 14, { ownerId: g.bob }); // Virginia Avenue: roll 1+3 -> 14
    s = act(s, g.ann, { type: 'roll_dice' }, [1, 3]).state;
    s = setPlayer(s, g.ann, { cash: 50 });
    const r = act(s, g.ann, { type: 'pay_debt' });
    expect(r.state.phase).toBe('resolving_debt');
    expect(r.state.debts[0]).toMatchObject({ kind: 'rent', amount: 12 });
  });
});

describe('bankruptcy to a player', () => {
  const setup = (n: number) => {
    const { state, ids } = startedGameN(n);
    const [ann, bob] = ids as [string, string];
    let s = own(state, ann, [1, 3, 5]);
    s = setProperty(s, 1, { buildings: 2 });
    s = setProperty(s, 3, { buildings: 1 });
    s = setProperty(s, 5, { mortgaged: true });
    s = setProperty(s, 39, { ownerId: bob });
    s = setPlayer(s, ann, { position: 36, cash: 20, getOutOfJailCards: 1 });
    s = { ...s, bank: { houses: 29, hotels: 12 } };
    s = act(s, ann, { type: 'roll_dice' }, [1, 2]).state;
    return { state: s, ids };
  };

  it('hands cash, properties and cards to the creditor and sells buildings to the bank', () => {
    const { state, ids } = setup(3);
    const [ann, bob] = ids as [string, string];
    expect(state.phase).toBe('resolving_debt');
    const r = act(state, ann, { type: 'declare_bankruptcy' });
    const s = r.state;

    // cash 20 + buildings sold (2*25 + 1*25 = 75) = 95. The 10% interest on the mortgaged railroad
    // is a real debt for Bob (not skimmed from his cash), settled before play moves on.
    expect(player(s, bob).cash).toBe(1500 + 95);
    expect(s.phase).toBe('resolving_debt');
    expect(s.debts).toMatchObject([{ debtorId: bob, creditorId: null, amount: 10, kind: 'inherited_mortgages', inherited: [5] }]);
    expect(availableActions(s, bob)).toEqual(expect.arrayContaining(['pay_debt']));
    expect(player(s, bob).getOutOfJailCards).toBe(1);
    expect([1, 3, 5].map((i) => prop(s, i).ownerId)).toEqual([bob, bob, bob]);
    expect(prop(s, 1).buildings + prop(s, 3).buildings).toBe(0);
    expect(prop(s, 5).mortgaged).toBe(true);
    expect(s.bank.houses).toBe(32);
    expect(player(s, ann)).toMatchObject({ bankrupt: true, cash: 0, getOutOfJailCards: 0 });
    expect(r.events[0]).toMatchObject({ type: 'player_bankrupt', creditorId: bob, propertiesTransferred: [1, 3, 5], cashTransferred: 95 });
    const paid = act(s, bob, { type: 'pay_debt' }).state;
    expect(player(paid, bob).cash).toBe(1500 + 95 - 10);
    // Play moves on to the next player
    expect(paid.phase).toBe('awaiting_roll');
    expect(paid.players[paid.currentPlayerIndex]!.id).toBe(bob);
    expect(paid.debts).toEqual([]);
  });

  it('lets the creditor lift an inherited mortgage on the spot instead of paying only the interest', () => {
    const { state, ids } = setup(3);
    const [ann, bob] = ids as [string, string];
    const s = act(state, ann, { type: 'declare_bankruptcy' }).state;
    const paid = act(s, bob, { type: 'pay_debt', unmortgage: [5] }).state;
    expect(prop(paid, 5).mortgaged).toBe(false);
    expect(player(paid, bob).cash).toBe(1500 + 95 - 110); // mortgage value 100 + 10%
    expect(paid.phase).toBe('awaiting_roll');
  });

  it('rejects lifting a property that was not inherited', () => {
    const { state, ids } = setup(3);
    const [ann, bob] = ids as [string, string];
    const s = act(state, ann, { type: 'declare_bankruptcy' }).state;
    expect(() => act(s, bob, { type: 'pay_debt', unmortgage: [1] })).toThrowError();
  });

  it('ends the game when only one player is left', () => {
    const { state, ids } = setup(2);
    const [ann, bob] = ids as [string, string];
    const r = act(state, ann, { type: 'declare_bankruptcy' });
    expect(r.state.phase).toBe('finished');
    expect(r.state.winnerId).toBe(bob);
    expect(r.events.at(-1)).toMatchObject({ type: 'game_over', winnerId: bob });
    expect(r.state.placements.map((p) => [p.playerId, p.place, p.points])).toEqual([[bob, 1, 4], [ann, 2, 0]]); // last of two earns nothing
    expect(availableActions(r.state, bob)).toEqual([]);
  });

  it('skips the bankrupt player in later turns', () => {
    const { state, ids } = setup(3);
    const [ann, bob, cy] = ids as [string, string, string];
    let s = act(state, ann, { type: 'declare_bankruptcy' }).state;
    s = act(s, bob, { type: 'pay_debt' }).state; // the inherited-mortgage interest
    s = act(s, bob, { type: 'roll_dice' }, [1, 2]).state;
    // Bob may be on a property; resolve any decision, then end the turn
    if (s.phase === 'awaiting_buy_decision') s = act(s, bob, { type: 'decline_property' }).state;
    if (s.phase === 'auction') for (const id of [cy, bob]) s = act(s, id, { type: 'auction_pass' }).state;
    s = act(s, bob, { type: 'end_turn' }).state;
    expect(s.players[s.currentPlayerIndex]!.id).toBe(cy);
    s = act(s, cy, { type: 'roll_dice' }, [1, 2]).state;
    if (s.phase === 'awaiting_buy_decision') s = act(s, cy, { type: 'decline_property' }).state;
    if (s.phase === 'auction') for (const id of [bob, cy]) s = act(s, id, { type: 'auction_pass' }).state;
    s = act(s, cy, { type: 'end_turn' }).state;
    expect(s.players[s.currentPlayerIndex]!.id).toBe(bob); // Ann is skipped
  });

  it('turns a hotel back into a hotel in the bank supply', () => {
    const { state, ids } = startedGameN(3);
    const [ann, bob] = ids as [string, string];
    let s = own(state, ann, [1, 3]);
    s = setProperty(setProperty(s, 1, { buildings: 5 }), 3, { buildings: 5 });
    s = setProperty(s, 39, { ownerId: bob });
    s = setPlayer(s, ann, { position: 36, cash: 0 });
    s = { ...s, bank: { houses: 32, hotels: 10 } };
    s = act(s, ann, { type: 'roll_dice' }, [1, 2]).state;
    s = act(s, ann, { type: 'declare_bankruptcy' }).state;
    expect(s.bank.hotels).toBe(12);
    expect(player(s, bob).cash).toBe(1500 + 250); // a hotel sells for 5 x $50 / 2 = $125, two streets
  });
});

describe('bankruptcy to the bank', () => {
  function annBrokeToBank(options = {}) {
    const { state, ids } = startedGameN(3, options);
    const [ann, bob, cy] = ids as [string, string, string];
    let s = own(state, ann, [1, 3]);
    s = setProperty(s, 3, { mortgaged: true, buildings: 0 });
    s = setPlayer(s, ann, { position: 2, cash: 0 });
    s = act(s, ann, { type: 'roll_dice' }, [1, 1]).state; // doubles -> Income Tax, owes $200
    return { state: s, ann, bob, cy };
  }

  it('releases properties unmortgaged and auctions them one after another', () => {
    const { state, ann, bob, cy } = annBrokeToBank();
    expect(state.debts[0]).toMatchObject({ kind: 'tax', creditorId: null });
    let s = act(state, ann, { type: 'declare_bankruptcy' }).state;
    expect(s.phase).toBe('auction');
    expect(s.auction).toMatchObject({ spaceIndex: 1, currentBidderId: bob });
    expect(s.auction!.bidderOrder).toEqual([bob, cy]); // the bankrupt player can't bid
    expect(prop(s, 3).mortgaged).toBe(false);

    s = act(s, bob, { type: 'auction_bid', amount: 10 }).state;
    s = act(s, cy, { type: 'auction_pass' }).state;
    expect(prop(s, 1).ownerId).toBe(bob);
    expect(s.phase).toBe('auction');
    expect(s.auction!.spaceIndex).toBe(3);

    s = act(s, bob, { type: 'auction_pass' }).state;
    s = act(s, cy, { type: 'auction_pass' }).state;
    expect(prop(s, 3).ownerId).toBeNull();
    expect(s.phase).toBe('awaiting_roll');
    expect(s.players[s.currentPlayerIndex]!.id).toBe(bob); // doubles extra roll is forfeited
    expect(s.pendingAuctions).toEqual([]);
  });

  it('just returns properties to the bank when auctions are off', () => {
    const { state, ann, bob } = annBrokeToBank({ auctionsEnabled: false });
    const s = act(state, ann, { type: 'declare_bankruptcy' }).state;
    expect(s.phase).toBe('awaiting_roll');
    expect(prop(s, 1).ownerId).toBeNull();
    expect(s.players[s.currentPlayerIndex]!.id).toBe(bob);
  });

  it('only the debtor can declare bankruptcy, and only while in debt', () => {
    const { state, ann, bob } = annBrokeToBank();
    expect(() => act(state, bob, { type: 'declare_bankruptcy' })).toThrowError(/do not owe a debt/);
    const fresh = startedGame();
    expect(() => act(fresh.state, fresh.ann, { type: 'declare_bankruptcy' })).toThrowError(/not allowed/);
    expect(player(act(state, ann, { type: 'declare_bankruptcy' }).state, ann).bankrupt).toBe(true);
  });
});
