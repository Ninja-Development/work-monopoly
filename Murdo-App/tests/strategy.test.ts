import { expect, test } from 'vitest';
import { decide, newMemory } from '../src/bot/strategy.js';
import type { ActionType, GameState, GameView, Property } from '../src/bot/types.js';
import { defaultSettings } from '../src/settings.js';

const strategy = defaultSettings().strategy;
const player = (id: string, over: Partial<GameState['players'][number]> = {}) => ({
  id, name: id, token: id, cash: 1500, position: 0, inJail: false, getOutOfJailCards: 0,
  buildingCredits: { houses: 0, hotels: 0 }, bankrupt: false, left: false, bot: false, ...over,
});
const own = (spaceIndex: number, ownerId: string): Property => ({ spaceIndex, ownerId, mortgaged: false, buildings: 0 });

function view(actions: ActionType[], state: Partial<GameState>, targets: GameView['actionTargets']['me'] = {}): GameView {
  return {
    state: {
      id: 'g', phase: 'awaiting_end_turn', players: [player('me'), player('them')], currentPlayerIndex: 0,
      properties: [], bank: { houses: 32, hotels: 12 }, debts: [], trades: [], eventSeq: 1,
      options: { sandbox: true }, ...state,
    },
    availableActions: { me: actions },
    actionTargets: { me: targets },
  };
}

const pick = (v: GameView) => decide(v, 'me', strategy, newMemory());

test('buys when it can keep its reserve, and declines when it cannot', () => {
  const at = (cash: number) =>
    view(['buy_property', 'decline_property'], {
      phase: 'awaiting_buy_decision', players: [player('me', { position: 39, cash })],
    });
  const later = (cash: number) => decide(at(cash), 'me', strategy, { ...newMemory(), lapsCompleted: 5 })?.action;
  expect(later(1500)).toBe('buy_property');
  expect(later(450)).toBe('decline_property');
  // In its first laps it spends deeper into the reserve.
  expect(pick(at(450))?.action).toBe('buy_property');
  expect(pick(at(420))?.action).toBe('decline_property');
});

test('passes rather than bid past its limit', () => {
  const at = (highBid: number) =>
    view(['auction_bid', 'auction_pass'], {
      phase: 'auction',
      auction: { kind: 'property', spaceIndex: 39, currentBidderId: 'me', highBid, highBidderId: 'them' },
    });
  expect(pick(at(100))?.action).toBe('auction_bid');
  expect(pick(at(400))?.action).toBe('auction_pass');
});

test('refuses to hand an opponent the last piece of a set for its list price', () => {
  const v = view(['accept_trade', 'reject_trade'], {
    properties: [own(37, 'them'), own(39, 'me')],
    trades: [{
      id: 't1', fromId: 'them', toId: 'me',
      give: { cash: 400, properties: [], jailCards: [] },
      receive: { cash: 0, properties: [39], jailCards: [] },
    }],
  });
  expect(pick(v)?.action).toBe('reject_trade');
});

test('offers to buy the property that completes its set', () => {
  const v = view(['propose_trade', 'end_turn'], { properties: [own(37, 'me'), own(39, 'them')] });
  expect(pick(v)?.body).toEqual({ toPlayerId: 'them', give: { cash: 660 }, receive: { properties: [39] } });
});

test('raises cash before giving up on a debt', () => {
  const debt = (targets: number[], actions: ActionType[]) =>
    view(actions, {
      phase: 'resolving_debt', players: [player('me', { cash: 10 })], properties: [own(5, 'me')],
      debts: [{ debtorId: 'me', amount: 100 }],
    }, { mortgage_property: targets });
  expect(pick(debt([5], ['mortgage_property', 'declare_bankruptcy']))?.action).toBe('mortgage_property');
  expect(pick(debt([], ['declare_bankruptcy']))?.action).toBe('declare_bankruptcy');
});

test('gets out of jail at once in its first five laps of the board, whatever the settings say', () => {
  const jailed = view(['roll_dice', 'use_jail_card', 'pay_jail_fine'], {
    phase: 'awaiting_roll', players: [player('me', { inJail: true, cash: 60 }), player('them')],
  });
  const at = (lapsCompleted: number, v = jailed) =>
    decide(v, 'me', { ...strategy, jail: 'stay', cashReserve: 500 }, { ...newMemory(), lapsCompleted })?.action;
  expect(at(0)).toBe('use_jail_card');
  expect(at(4)).toBe('use_jail_card');
  expect(at(4, { ...jailed, availableActions: { me: ['roll_dice', 'pay_jail_fine'] } })).toBe('pay_jail_fine');
  expect(at(5)).toBe('roll_dice');
});

test('hands a rival their last card when the set it gets back is as good', () => {
  // I need New York (orange); they need Connecticut (light blue), which I hold.
  const properties = [own(16, 'me'), own(18, 'me'), own(19, 'them'), own(6, 'them'), own(8, 'them'), own(9, 'me')];
  // Too short of cash to buy New York outright.
  const players = [player('me', { cash: 300 }), player('them')];
  const offer = pick(view(['propose_trade', 'end_turn'], { properties, players }));
  expect(offer?.action).toBe('propose_trade');
  expect(offer?.body).toMatchObject({ toPlayerId: 'them', give: { properties: [9] }, receive: { properties: [19] } });
});

test('will not swap a strong set for a weak one', () => {
  // They would finish orange; I would only finish brown.
  const v = view(['accept_trade', 'reject_trade'], {
    properties: [own(1, 'me'), own(3, 'them'), own(16, 'them'), own(18, 'them'), own(19, 'me')],
    trades: [{
      id: 't1', fromId: 'them', toId: 'me',
      give: { cash: 100, properties: [3], jailCards: [] },
      receive: { cash: 0, properties: [19], jailCards: [] },
    }],
  });
  expect(pick(v)?.action).toBe('reject_trade');
});

test('asks for both missing cards of a set in one offer', () => {
  const v = view(['propose_trade', 'end_turn'], { properties: [own(16, 'me'), own(18, 'them'), own(19, 'them')] });
  expect(pick(v)?.body).toMatchObject({ receive: { properties: [18, 19] } });
});

test('mortgages a spare property to afford the card that completes a set', () => {
  const v = view(['decline_property', 'mortgage_property'], {
    phase: 'awaiting_buy_decision', players: [player('me', { position: 39, cash: 350 }), player('them')],
    properties: [own(37, 'me'), own(5, 'me')],
  }, { mortgage_property: [5, 37] });
  expect(pick(v)).toMatchObject({ action: 'mortgage_property', body: { spaceIndex: 5 } });
});

// Orange is 16, 18 and 19: a house costs $100.
const orange = (buildings: number, ownerId = 'me'): Property[] =>
  [16, 18, 19].map((i) => ({ ...own(i, ownerId), buildings }));
/** A rival's turn, with the rival standing on `position`. */
const theirTurn = (actions: ActionType[], cash: number, position: number, properties: Property[], targets: GameView['actionTargets']['me']) =>
  view(actions, { phase: 'awaiting_roll', currentPlayerIndex: 1, players: [player('me', { cash }), player('them', { position })], properties }, targets);

test('holds its cash until a rival is a roll away, then builds, even on their turn', () => {
  const at = (cash: number, position: number) => theirTurn(['build'], cash, position, orange(0), { build: [16, 18, 19] });
  expect(pick(at(300, 30))).toBeNull();
  expect(pick(at(300, 10))?.action).toBe('build');
  // With plenty to spare there is nothing to wait for.
  expect(pick(at(900, 30))?.action).toBe('build');
});

test('mortgages spare property to reach three houses, but not to go further', () => {
  const at = (buildings: number, position: number) =>
    theirTurn(['mortgage_property'], 200, position, [...orange(buildings), own(39, 'me')], { mortgage_property: [39] });
  expect(pick(at(2, 10))?.body).toEqual({ spaceIndex: 39 });
  expect(pick(at(3, 10))).toBeNull();
  expect(pick(at(2, 30))).toBeNull();
});

test('does not lift a mortgage while a set still wants houses', () => {
  const at = (cash: number, buildings: number) =>
    view(['unmortgage_property', 'end_turn'], {
      players: [player('me', { cash }), player('them', { position: 30 })],
      properties: [...orange(buildings), { ...own(5, 'me'), mortgaged: true }],
    }, { unmortgage_property: [5] });
  expect(pick(at(300, 1))?.action).toBe('end_turn');
  expect(pick(at(300, 3))?.action).toBe('unmortgage_property');
  expect(pick(at(900, 1))?.action).toBe('unmortgage_property');
});

test('stops at four houses while a rival has a set that could use the bank\'s houses', () => {
  const at = (theirs: Property[]) =>
    view(['build', 'end_turn'], { properties: [...orange(4), ...theirs] }, { build: [16, 18, 19] });
  expect(pick(at([own(37, 'them'), own(39, 'them')]))?.action).toBe('end_turn');
  expect(pick(at([own(37, 'them')]))?.action).toBe('build');
});
