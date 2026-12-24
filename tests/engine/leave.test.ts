import { describe, expect, it } from 'vitest';
import { addPlayer, applyAction, availableActions, createGame, type Action, type GameState } from '../../src/engine/index.js';
import { fixedDice, setPlayer, setProperty, startedGame, startedGameN, TABLE } from '../helpers.js';

const act = (s: GameState, id: string, a: Action, dice: number[] = []) => applyAction(s, id, a, fixedDice(...dice));
const player = (s: GameState, id: string) => s.players.find((p) => p.id === id)!;
const prop = (s: GameState, i: number) => s.properties.find((p) => p.spaceIndex === i)!;
const own = (s: GameState, id: string, spaces: number[]) => spaces.reduce((acc, i) => setProperty(acc, i, { ownerId: id }), s);
const leave = (s: GameState, id: string) => act(s, id, { type: 'leave_game' });
const current = (s: GameState) => s.players[s.currentPlayerIndex]!.id;

describe('leaving a lobby', () => {
  it('removes the player, who can then join again', () => {
    let s = createGame(TABLE, 'g');
    const a = addPlayer(s, 'Ann', 'dog');
    const b = addPlayer(a.state, 'Bob', 'car');
    expect(availableActions(b.state, a.player.id)).toEqual(['start_game', 'leave_game']);
    const r = leave(b.state, a.player.id);
    expect(r.state.phase).toBe('lobby');
    expect(r.state.players.map((p) => p.name)).toEqual(['Bob']);
    expect(r.events).toEqual([{ type: 'player_left', playerId: a.player.id, creditorId: null, propertiesTransferred: [], cashTransferred: 0 }]);
    s = addPlayer(r.state, 'Ann', 'dog', a.player.id).state; // same identity can come back
    expect(s.players).toHaveLength(2);
  });

  it('is offered only to people in the game', () => {
    const { state } = startedGameN(2);
    expect(availableActions({ ...state, phase: 'lobby' }, 'stranger')).toEqual(['start_game']);
  });
});

describe('leaving a started game', () => {
  it('hands cash and properties to the bank, returns buildings, cards and mortgages, and offers the properties for auction', () => {
    const { state, ids } = startedGameN(3);
    const [ann, bob, cy] = ids as [string, string, string];
    let s = own(state, ann, [1, 3, 5]);
    s = setProperty(setProperty(s, 1, { buildings: 2 }), 3, { buildings: 1 });
    s = setProperty(s, 5, { mortgaged: true });
    s = { ...s, bank: { houses: 29, hotels: 12 } };
    s = setPlayer(s, ann, { cash: 700, getOutOfJailCards: 1 });
    s = { ...s, decks: { ...s.decks, chance: { ...s.decks.chance, jailCardHolder: ann } } };

    const r = leave(s, ann);
    expect(player(r.state, ann)).toMatchObject({ cash: 0, bankrupt: true, left: true, getOutOfJailCards: 0 });
    expect(r.events.find((e) => e.type === 'player_left')).toMatchObject({ playerId: ann, creditorId: null, propertiesTransferred: [1, 3, 5], cashTransferred: 0 });
    expect([1, 3, 5].map((i) => prop(r.state, i))).toMatchObject([
      { ownerId: null, buildings: 0, mortgaged: false },
      { ownerId: null, buildings: 0, mortgaged: false },
      { ownerId: null, buildings: 0, mortgaged: false },
    ]);
    expect(r.state.bank.houses).toBe(32);
    expect(r.state.decks.chance.jailCardHolder).toBeNull();
    // Nobody got the cash: it went back to the bank
    expect([bob, cy].map((id) => player(r.state, id).cash)).toEqual([1500, 1500]);

    // Her properties are auctioned one after another, Bob (next in line) bidding first
    expect(r.state.phase).toBe('auction');
    expect(r.state.auction).toMatchObject({ spaceIndex: 1, currentBidderId: bob });
    expect(r.state.auction!.bidderOrder).toEqual([bob, cy]);
    expect(r.state.pendingAuctions).toEqual([3, 5]);
    expect(availableActions(r.state, ann)).toEqual([]);

    // Run all three auctions: Bob buys the first, the rest go unsold; then the turn moves on.
    let t = act(r.state, bob, { type: 'auction_bid', amount: 50 }).state;
    t = act(t, cy, { type: 'auction_pass' }).state;
    expect(prop(t, 1).ownerId).toBe(bob);
    for (const id of [bob, cy, bob, cy]) {
      if (t.phase !== 'auction') break;
      t = act(t, t.auction!.currentBidderId, { type: 'auction_pass' }).state;
      void id;
    }
    expect(t.phase).toBe('awaiting_roll');
    expect(current(t)).toBe(bob); // Ann (the turn player) left, so the turn passes on
  });

  it('simply releases the properties when auctions are off', () => {
    const { state, ids } = startedGameN(3, { auctionsEnabled: false });
    const [ann, bob] = ids as [string, string, string];
    const r = leave(own(state, ann, [1, 3]), ann);
    expect(prop(r.state, 1).ownerId).toBeNull();
    expect(r.state.phase).toBe('awaiting_roll');
    expect(current(r.state)).toBe(bob);
  });

  it('lets a player who is not on turn leave without disturbing the turn', () => {
    const { state, ids } = startedGameN(3);
    const [ann, bob, cy] = ids as [string, string, string];
    const r = leave(own(state, cy, [1]), cy);
    expect(r.state.phase).toBe('auction');
    expect(r.state.auction!.bidderOrder).toEqual([bob, ann]); // bidding starts left of the turn player
    let t = r.state;
    t = act(t, bob, { type: 'auction_pass' }).state;
    t = act(t, ann, { type: 'auction_pass' }).state;
    expect(t.phase).toBe('awaiting_roll'); // back to where Ann was: still to roll
    expect(current(t)).toBe(ann);
    expect(availableActions(t, ann)).toContain('roll_dice');
  });

  it('keeps a pending purchase decision for the turn player when someone else leaves', () => {
    const { state, ids } = startedGameN(3);
    const [ann, , cy] = ids as [string, string, string];
    let s = act(own(state, cy, [1]), ann, { type: 'roll_dice' }, [1, 2]).state; // Ann lands on Baltic Avenue (3)
    expect(s.phase).toBe('awaiting_buy_decision');
    s = leave(s, cy).state; // Cy's property is auctioned first ...
    expect(s.phase).toBe('auction');
    for (let i = 0; i < 4 && s.phase === 'auction'; i++) s = act(s, s.auction!.currentBidderId, { type: 'auction_pass' }).state;
    expect(s.phase).toBe('awaiting_buy_decision'); // ... then Ann still has her choice to make
    expect(availableActions(s, ann)).toContain('buy_property');
  });

  it('ends the game when only one player would be left', () => {
    const { state, ids } = startedGameN(2);
    const [ann, bob] = ids as [string, string];
    const r = leave(state, ann);
    expect(r.state).toMatchObject({ phase: 'finished', winnerId: bob });
    expect(r.events.at(-1)).toMatchObject({ type: 'game_over', winnerId: bob });
    expect(r.state.placements.map((p) => [p.playerId, p.points])).toEqual([[bob, 4], [ann, 0]]);
  });

  it('cannot be used to dodge a debt: a debtor\'s assets go to their creditor', () => {
    const g = startedGame();
    let s = own(g.state, g.ann, [1, 3]);
    s = setProperty(s, 39, { ownerId: g.bob });
    s = setPlayer(s, g.ann, { position: 36, cash: 10 });
    s = act(s, g.ann, { type: 'roll_dice' }, [1, 2]).state; // owes Bob rent on Boardwalk
    expect(s.phase).toBe('resolving_debt');
    const r = leave(s, g.ann);
    expect(player(r.state, g.bob).cash).toBe(1510);
    expect([1, 3].map((i) => prop(r.state, i).ownerId)).toEqual([g.bob, g.bob]);
    expect(r.events.find((e) => e.type === 'player_left')).toMatchObject({ creditorId: g.bob });
    expect(r.state.phase).toBe('finished'); // two players: Bob wins
  });

  it('cancels trades involving the leaver', () => {
    const { state, ids } = startedGameN(3);
    const [ann, bob, cy] = ids as [string, string, string];
    let s = act(state, bob, { type: 'propose_trade', toPlayerId: cy, give: { cash: 10, properties: [], jailCards: [] }, receive: { cash: 0, properties: [], jailCards: [] } }).state;
    s = act(s, bob, { type: 'propose_trade', toPlayerId: ann, give: { cash: 5, properties: [], jailCards: [] }, receive: { cash: 0, properties: [], jailCards: [] } }).state;
    const r = leave(s, cy);
    expect(r.state.trades).toHaveLength(1);
    expect(r.state.trades[0]!.toId).toBe(ann);
    expect(r.events.some((e) => e.type === 'trade_cancelled')).toBe(true);
  });

  it('sends the space a player was deciding on to auction, then moves the turn on', () => {
    const { state, ids } = startedGameN(3);
    const [ann, bob, cy] = ids as [string, string, string];
    let s = act(state, ann, { type: 'roll_dice' }, [1, 2]).state;
    expect(s.phase).toBe('awaiting_buy_decision');
    s = leave(s, ann).state;
    expect(s.phase).toBe('auction');
    expect(s.auction).toMatchObject({ spaceIndex: 3, currentBidderId: bob });
    s = act(s, bob, { type: 'auction_bid', amount: 20 }).state;
    s = act(s, cy, { type: 'auction_pass' }).state;
    expect(prop(s, 3).ownerId).toBe(bob);
    expect(s.phase).toBe('awaiting_roll');
    expect(current(s)).toBe(bob);
  });
});

describe('leaving in the middle of an auction', () => {
  /** Ann declines Baltic Avenue; bidding order is Bob, Cy, Di, then Ann. */
  function bidding() {
    const { state, ids } = startedGameN(4);
    const [ann, bob, cy, di] = ids as [string, string, string, string];
    let s = act(state, ann, { type: 'roll_dice' }, [1, 2]).state;
    s = act(s, ann, { type: 'decline_property' }).state;
    return { s, ann, bob, cy, di };
  }

  it('hands the bidding on when the bidder whose turn it is leaves', () => {
    const { s, bob, cy } = bidding();
    expect(s.auction!.currentBidderId).toBe(bob);
    const r = leave(s, bob);
    expect(r.state.phase).toBe('auction');
    expect(r.state.auction!.currentBidderId).toBe(cy);
    expect(r.state.auction!.passed).toContain(bob);
  });

  it('voids the high bid when the high bidder leaves, and reopens the bidding to everyone who had passed', () => {
    const { s, ann, bob, cy, di } = bidding();
    let t = act(s, bob, { type: 'auction_bid', amount: 90 }).state;
    t = act(t, cy, { type: 'auction_pass' }).state;
    expect(t.auction).toMatchObject({ highBid: 90, highBidderId: bob, currentBidderId: di });
    const r = leave(t, bob);
    expect(r.events).toContainEqual({ type: 'auction_bid_withdrawn', playerId: bob, amount: 90 });
    expect(r.state.auction).toMatchObject({ highBid: 0, highBidderId: null, currentBidderId: di });
    expect(r.state.auction!.passed).toEqual([bob]); // Cy may bid again
    // Cy can still win it, and the price is whatever is bid now
    let u = act(r.state, di, { type: 'auction_pass' }).state;
    expect(u.auction!.currentBidderId).toBe(ann);
    u = act(u, ann, { type: 'auction_pass' }).state;
    expect(u.auction!.currentBidderId).toBe(cy);
    u = act(u, cy, { type: 'auction_bid', amount: 15 }).state;
    expect(prop(u, 3).ownerId).toBe(cy);
    expect(player(u, cy).cash).toBe(1485);
  });

  it('settles the auction when the leaver was the only one still to bid against the high bidder', () => {
    const { s, ann, bob, cy, di } = bidding();
    let t = act(s, bob, { type: 'auction_pass' }).state;
    t = act(t, cy, { type: 'auction_bid', amount: 30 }).state;
    t = act(t, di, { type: 'auction_pass' }).state;
    expect(t.auction!.currentBidderId).toBe(ann);
    const r = leave(t, ann);
    expect(prop(r.state, 3).ownerId).toBe(cy);
    expect(player(r.state, cy).cash).toBe(1470);
    expect(current(r.state)).toBe(bob); // Ann (turn player) left, so the turn passes
    expect(r.state.phase).toBe('awaiting_roll');
  });
});

describe('debts owed to a leaver', () => {
  it('are collected by the bank instead', () => {
    const { state, ids } = startedGameN(3);
    const [ann, bob, cy] = ids as [string, string, string];
    const debt = { debtorId: cy, creditorId: ann, amount: 10, reason: 'birthday', payees: null, kind: 'collect_each' as const, spaceIndex: null, inherited: null };
    const s = setPlayer({ ...state, phase: 'resolving_debt' as const, debts: [debt] }, cy, { cash: 3 });
    const r = leave(s, ann);
    expect(r.state.debts).toMatchObject([{ debtorId: cy, creditorId: null, amount: 10 }]);
    expect(r.state.phase).toBe('resolving_debt'); // Cy must still pay (the bank, now)
    expect(player(r.state, bob).cash).toBe(1500);
  });

  it('drop the leaver\'s share of a pay-each-player debt', () => {
    const { state, ids } = startedGameN(3);
    const [ann, bob, cy] = ids as [string, string, string];
    const debt = { debtorId: cy, creditorId: null, amount: 100, reason: 'chairman', payees: [ann, bob], kind: 'card' as const, spaceIndex: null, inherited: null };
    const s = { ...state, phase: 'resolving_debt' as const, debts: [debt] };
    const r = leave(s, ann);
    expect(r.state.debts).toMatchObject([{ debtorId: cy, payees: [bob], amount: 50 }]);
  });
});

describe('who may leave', () => {
  it('lists leave_game for every active player, and nobody who is already out or after the game ends', () => {
    const { state, ids } = startedGameN(3);
    const [ann, bob] = ids as [string, string, string];
    expect(availableActions(state, bob)).toContain('leave_game');
    const out = leave(setPlayer(state, ann, {}), ann).state;
    expect(availableActions(out, ann)).toEqual([]);
    expect(() => leave(out, ann)).toThrowError();
    expect(availableActions({ ...state, phase: 'finished' }, bob)).toEqual([]);
  });
});
