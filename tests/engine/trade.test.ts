import { describe, expect, it } from 'vitest';
import {
  actionTargets,
  applyAction,
  availableActions,
  type Action,
  type GameState,
  type TradeAssets,
} from '../../src/engine/index.js';
import { fixedDice, setPlayer, setProperty, startedGame, startedGameN } from '../helpers.js';

const nothing: TradeAssets = { cash: 0, properties: [], jailCards: [] };
const assets = (a: Partial<TradeAssets>): TradeAssets => ({ ...nothing, ...a });
const act = (s: GameState, id: string, a: Action, dice: number[] = []) => applyAction(s, id, a, fixedDice(...dice));
const player = (s: GameState, id: string) => s.players.find((p) => p.id === id)!;
const prop = (s: GameState, i: number) => s.properties.find((p) => p.spaceIndex === i)!;
const own = (s: GameState, id: string, spaces: number[]) => spaces.reduce((acc, i) => setProperty(acc, i, { ownerId: id }), s);

const propose = (s: GameState, from: string, to: string, give: Partial<TradeAssets>, receive: Partial<TradeAssets>) =>
  act(s, from, { type: 'propose_trade', toPlayerId: to, give: assets(give), receive: assets(receive) });

describe('proposing a trade', () => {
  it('adds a pending proposal and reports it', () => {
    const { state, ann, bob } = startedGame();
    const r = propose(own(state, ann, [1]), ann, bob, { properties: [1] }, { cash: 100 });
    expect(r.state.trades).toEqual([
      { id: 'trade-1', fromId: ann, toId: bob, give: assets({ properties: [1] }), receive: assets({ cash: 100 }), unmortgage: [], expiresAt: null },
    ]);
    expect(r.events[0]).toMatchObject({ type: 'trade_proposed' });
    expect(r.state.nextTradeId).toBe(2);
    expect(prop(r.state, 1).ownerId).toBe(ann); // nothing moves until it is accepted
  });

  it('can be proposed by a player whose turn it is not', () => {
    const { state, ann, bob } = startedGame();
    const r = propose(own(state, bob, [3]), bob, ann, { properties: [3] }, {});
    expect(r.state.trades).toHaveLength(1);
  });

  it.each<[string, (s: GameState, a: string, b: string) => GameState, Partial<TradeAssets>, Partial<TradeAssets>, RegExp]>([
    ['an empty trade', (s) => s, {}, {}, /must include something/],
    ['cash the player does not have', (s) => s, { cash: 5000 }, {}, /only has/],
    ['negative cash', (s) => s, { cash: -5 }, {}, /whole number/],
    ['fractional cash', (s) => s, { cash: 10.5 }, {}, /whole number/],
    ['a property they do not own', (s) => s, { properties: [1] }, {}, /does not own/],
    ['something that is not a property', (s) => s, { properties: [0] }, {}, /not a property/],
    ['a property listed twice', (s, a) => own(s, a, [1]), { properties: [1, 1] }, {}, /twice/],
    ['a jail card they do not hold', (s) => s, { jailCards: ['chance'] }, {}, /does not hold/],
    ['the other side\'s missing property', (s) => s, {}, { properties: [3] }, /does not own/],
  ])('rejects %s', (_name, setup, give, receive, message) => {
    const { state, ann, bob } = startedGame();
    expect(() => propose(setup(state, ann, bob), ann, bob, give, receive)).toThrowError(message);
  });

  it('rejects trading with yourself, with an unknown player, or with a bankrupt one', () => {
    const { state, ann, bob } = startedGame();
    expect(() => propose(state, ann, ann, { cash: 10 }, {})).toThrowError(/yourself/);
    expect(() => propose(state, ann, 'nobody', { cash: 10 }, {})).toThrowError(/Unknown player/);
    expect(() => propose(setPlayer(state, bob, { bankrupt: true }), ann, bob, { cash: 10 }, {})).toThrowError(/must still be in the game/);
  });

  it('refuses streets whose colour group has buildings', () => {
    const { state, ann, bob } = startedGame();
    const built = setProperty(own(state, ann, [1, 3]), 3, { buildings: 1 });
    expect(() => propose(built, ann, bob, { properties: [1] }, {})).toThrowError(/has buildings/);
    // Railroads and unaffected groups are fine
    expect(propose(own(built, ann, [5]), ann, bob, { properties: [5] }, {}).state.trades).toHaveLength(1);
  });

  it('is allowed at any time during the game, but not in the lobby or after it ends', () => {
    const { state, ann, bob } = startedGame();
    for (const phase of ['awaiting_roll', 'awaiting_buy_decision', 'auction', 'resolving_debt', 'awaiting_end_turn'] as const) {
      expect(propose({ ...state, phase }, ann, bob, { cash: 10 }, {}).state.trades).toHaveLength(1);
    }
    for (const phase of ['lobby', 'finished'] as const) {
      expect(() => propose({ ...state, phase }, ann, bob, { cash: 10 }, {})).toThrowError();
    }
  });
});

describe('answering a trade', () => {
  const pending = () => {
    const g = startedGame();
    let s = own(g.state, g.ann, [1]);
    s = own(s, g.bob, [3, 5]);
    const r = propose(s, g.ann, g.bob, { properties: [1], cash: 50 }, { properties: [5] });
    return { ...g, state: r.state, id: 'trade-1' };
  };

  it('accepting swaps cash and properties', () => {
    const { state, ann, bob, id } = pending();
    const r = act(state, bob, { type: 'accept_trade', tradeId: id });
    expect(prop(r.state, 1).ownerId).toBe(bob);
    expect(prop(r.state, 5).ownerId).toBe(ann);
    expect(player(r.state, ann).cash).toBe(1450);
    expect(player(r.state, bob).cash).toBe(1550);
    expect(r.state.trades).toEqual([]);
    expect(r.events[0]).toMatchObject({ type: 'trade_accepted' });
  });

  it('swaps Get Out of Jail Free cards, including the deck holder', () => {
    const g = startedGame();
    const s = setPlayer(
      { ...g.state, decks: { ...g.state.decks, chance: { ...g.state.decks.chance, jailCardHolder: g.ann } } },
      g.ann,
      { getOutOfJailCards: 1 },
    );
    const proposed = propose(s, g.ann, g.bob, { jailCards: ['chance'] }, { cash: 75 }).state;
    const r = act(proposed, g.bob, { type: 'accept_trade', tradeId: 'trade-1' });
    expect(r.state.decks.chance.jailCardHolder).toBe(g.bob);
    expect(player(r.state, g.ann).getOutOfJailCards).toBe(0);
    expect(player(r.state, g.bob).getOutOfJailCards).toBe(1);
    expect(player(r.state, g.ann).cash).toBe(1575);
  });

  it('only the recipient may accept or reject, and only the proposer may withdraw', () => {
    const { state, ann, bob, id } = pending();
    expect(() => act(state, ann, { type: 'accept_trade', tradeId: id })).toThrowError(/Only the player the trade was offered to/);
    expect(() => act(state, ann, { type: 'reject_trade', tradeId: id })).toThrowError(/Only the player the trade was offered to/);
    expect(() => act(state, bob, { type: 'cancel_trade', tradeId: id })).toThrowError(/Only the player who proposed/);
  });

  it('rejecting or withdrawing removes the proposal and moves nothing', () => {
    const { state, ann, bob, id } = pending();
    const rejected = act(state, bob, { type: 'reject_trade', tradeId: id });
    expect(rejected.state.trades).toEqual([]);
    expect(rejected.events[0]).toEqual({ type: 'trade_rejected', tradeId: id, byPlayerId: bob });
    expect(prop(rejected.state, 1).ownerId).toBe(ann);

    const withdrawn = act(state, ann, { type: 'cancel_trade', tradeId: id });
    expect(withdrawn.state.trades).toEqual([]);
    expect(withdrawn.events[0]).toEqual({ type: 'trade_cancelled', tradeId: id, reason: 'withdrawn' });
  });

  it('reports an unknown trade', () => {
    const { state, bob } = pending();
    expect(() => act(state, bob, { type: 'accept_trade', tradeId: 'trade-99' })).toThrowError(/No pending trade/);
  });

  it('checks the trade again on acceptance, in case things changed', () => {
    const { state, ann, bob, id } = pending();
    const spent = setPlayer(state, ann, { cash: 10 }); // can no longer afford the $50
    expect(() => act(spent, bob, { type: 'accept_trade', tradeId: id })).toThrowError(/only has \$10/);
    expect(spent.trades).toHaveLength(1); // still pending, and can be withdrawn
    const gone = setProperty(state, 5, { ownerId: ann });
    expect(() => act(gone, bob, { type: 'accept_trade', tradeId: id })).toThrowError(/does not own/);
  });

  it('cancels other proposals that the accepted trade made impossible', () => {
    const g = startedGameN(3);
    const [ann, bob, cy] = g.ids as [string, string, string];
    let s = own(g.state, ann, [1]);
    s = propose(s, ann, bob, { properties: [1] }, {}).state;
    s = propose(s, ann, cy, { properties: [1] }, {}).state;
    const r = act(s, bob, { type: 'accept_trade', tradeId: 'trade-1' });
    expect(r.state.trades).toEqual([]);
    expect(r.events).toContainEqual({ type: 'trade_cancelled', tradeId: 'trade-2', reason: 'no_longer_valid' });
    expect(prop(r.state, 1).ownerId).toBe(bob);
  });
});

describe('mortgaged properties', () => {
  it('stay mortgaged, and the receiver pays 10% interest straight away', () => {
    const { state, ann, bob } = startedGame();
    const s = setProperty(own(state, ann, [3]), 3, { mortgaged: true }); // Baltic: mortgage value 30, interest 3
    const proposed = propose(s, ann, bob, { properties: [3] }, {}).state;
    const r = act(proposed, bob, { type: 'accept_trade', tradeId: 'trade-1' });
    expect(prop(r.state, 3)).toMatchObject({ ownerId: bob, mortgaged: true });
    expect(player(r.state, bob).cash).toBe(1497);
    expect(r.events).toContainEqual(expect.objectContaining({ type: 'cash_paid', playerId: bob, amount: 3 }));
  });

  it('cannot be traded to someone who cannot afford the interest', () => {
    const { state, ann, bob } = startedGame();
    const s = setPlayer(setProperty(own(state, ann, [12]), 12, { mortgaged: true }), bob, { cash: 82 }); // interest $8
    expect(() => propose(setPlayer(s, bob, { cash: 5 }), ann, bob, { properties: [12] }, {})).toThrowError(/cannot afford the mortgage interest/);
    expect(propose(s, ann, bob, { properties: [12] }, {}).state.trades).toHaveLength(1);
  });

  it('counts cash received in the same trade towards the interest', () => {
    const { state, ann, bob } = startedGame();
    const s = setPlayer(setProperty(own(state, ann, [3]), 3, { mortgaged: true }), ann, { cash: 0 });
    const poorBob = setPlayer(s, bob, { cash: 2 });
    expect(() => propose(poorBob, ann, bob, { properties: [3] }, {})).toThrowError(/afford the mortgage interest/);
    // Ann pays Bob nothing here; instead Bob is paid $20 by Ann in the swap
    const flush = setPlayer(poorBob, ann, { cash: 20 });
    expect(propose(flush, ann, bob, { properties: [3], cash: 20 }, {}).state.trades).toHaveLength(1);
  });
});

describe('what trades change in the game', () => {
  it('completing a colour set through a trade allows building', () => {
    const { state, ann, bob } = startedGame();
    const s = own(own(state, ann, [1]), bob, [3]);
    expect(actionTargets(s, ann).build).toBeUndefined();
    const proposed = propose(s, ann, bob, { cash: 200 }, { properties: [3] }).state;
    const after = act(proposed, bob, { type: 'accept_trade', tradeId: 'trade-1' }).state;
    expect(actionTargets(after, ann).build).toEqual([1, 3]); // Ann now holds the full brown set
  });

  it('the new owner collects rent', () => {
    const { state, ann, bob } = startedGame();
    const proposed = propose(own(state, ann, [3]), ann, bob, { properties: [3] }, {}).state;
    const traded = act(proposed, bob, { type: 'accept_trade', tradeId: 'trade-1' }).state;
    const afterTurn = act(traded, ann, { type: 'roll_dice' }, [1, 2]).state; // Ann lands on Baltic, now Bob's
    expect(player(afterTurn, ann).cash).toBe(1496);
    expect(player(afterTurn, bob).cash).toBe(1504);
  });
});

describe('who can do what', () => {
  it('offers answering actions to the right players, and proposing to everyone', () => {
    const { state, ann, bob } = startedGame();
    const s = propose(state, ann, bob, { cash: 10 }, {}).state;
    expect(availableActions(s, ann)).toEqual(['roll_dice', 'propose_trade', 'cancel_trade', 'leave_game']);
    expect(availableActions(s, bob)).toEqual(['propose_trade', 'accept_trade', 'reject_trade', 'leave_game']);
  });

  it('offers trade actions mid-purchase too, and a pending trade can be accepted then', () => {
    const { state, ann, bob } = startedGame();
    const s = propose(state, ann, bob, { cash: 10 }, {}).state;
    const mid = { ...s, phase: 'awaiting_buy_decision' as const };
    expect(availableActions(mid, bob)).toEqual(expect.arrayContaining(['propose_trade', 'accept_trade', 'reject_trade']));
    expect(act(mid, bob, { type: 'accept_trade', tradeId: 'trade-1' }).state.trades).toEqual([]);
  });

  it('pending proposals survive turn changes, and can be answered on anyone\'s turn', () => {
    const { state, ann, bob } = startedGame();
    let s = propose(state, ann, bob, { cash: 10 }, {}).state;
    s = act(s, ann, { type: 'roll_dice' }, [1, 2]).state;
    if (s.phase === 'awaiting_buy_decision') s = act(s, ann, { type: 'decline_property' }).state;
    if (s.phase === 'auction') for (const id of [bob, ann]) s = act(s, id, { type: 'auction_pass' }).state;
    s = act(s, ann, { type: 'end_turn' }).state;
    expect(s.players[s.currentPlayerIndex]!.id).toBe(bob);
    expect(act(s, bob, { type: 'accept_trade', tradeId: 'trade-1' }).state.trades).toEqual([]);
  });
});

describe('bankruptcy', () => {
  it('voids pending proposals involving the bankrupt player', () => {
    const g = startedGameN(3);
    const [ann, bob, cy] = g.ids as [string, string, string];
    let s = setProperty(g.state, 39, { ownerId: bob });
    s = propose(s, cy, ann, { cash: 10 }, {}).state; // Cy -> Ann
    s = propose(s, bob, cy, { cash: 10 }, {}).state; // Bob -> Cy, unrelated to Ann
    s = setPlayer(s, ann, { position: 36, cash: 0 });
    s = act(s, ann, { type: 'roll_dice' }, [1, 2]).state; // owes Bob rent on Boardwalk
    expect(s.phase).toBe('resolving_debt');
    const r = act(s, ann, { type: 'declare_bankruptcy' });
    expect(r.state.trades.map((t) => t.id)).toEqual(['trade-2']);
    expect(r.events).toContainEqual({ type: 'trade_cancelled', tradeId: 'trade-1', reason: 'no_longer_valid' });
  });
});
