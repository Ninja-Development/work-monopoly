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
  expect(pick(at(1500))?.action).toBe('buy_property');
  expect(pick(at(450))?.action).toBe('decline_property');
});

test('passes rather than bid past its limit', () => {
  const at = (highBid: number) =>
    view(['auction_bid', 'auction_pass'], {
      phase: 'auction',
      auction: { kind: 'property', spaceIndex: 39, currentBidderId: 'me', highBid, highBidderId: 'them' },
    });
  expect(pick(at(100))?.action).toBe('auction_bid');
  expect(pick(at(390))?.action).toBe('auction_pass');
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
  expect(pick(v)?.body).toEqual({ toPlayerId: 'them', give: { cash: 640 }, receive: { properties: [39] } });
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
