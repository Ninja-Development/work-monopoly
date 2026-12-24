import { describe, expect, it } from 'vitest';
import { addPlayer, applyAction, availableActions, createGame, type GameState } from '../../src/engine/index.js';
import { fixedDice, quietChest, setPlayer, TABLE } from '../helpers.js';

function threePlayers(options = {}) {
  let s = createGame({ ...TABLE, ...options }, 'auc');
  const ann = addPlayer(s, 'Ann', 'dog');
  const bob = addPlayer(ann.state, 'Bob', 'car');
  const cy = addPlayer(bob.state, 'Cy', 'hat');
  s = applyAction(cy.state, ann.player.id, { type: 'start_game' }, fixedDice()).state;
  return { state: s, ann: ann.player.id, bob: bob.player.id, cy: cy.player.id };
}

const act = (s: GameState, id: string, a: Parameters<typeof applyAction>[2], dice: number[] = []) =>
  applyAction(s, id, a, fixedDice(...dice));
const cash = (s: GameState, id: string) => s.players.find((p) => p.id === id)!.cash;
const owner = (s: GameState, idx: number) => s.properties.find((p) => p.spaceIndex === idx)!.ownerId;

/** Ann rolls to Baltic (3) and declines, starting an auction. */
function auctionOnBaltic(options = {}) {
  const g = threePlayers(options);
  const rolled = act(g.state, g.ann, { type: 'roll_dice' }, [1, 2]).state;
  const declined = act(rolled, g.ann, { type: 'decline_property' });
  return { ...g, state: declined.state, events: declined.events };
}

describe('auction start', () => {
  it('declining a property starts an auction with the next player bidding first', () => {
    const { state, bob, ann, events } = auctionOnBaltic();
    expect(state.phase).toBe('auction');
    expect(state.auction).toMatchObject({ spaceIndex: 3, currentBidderId: bob, highBid: 0, highBidderId: null });
    expect(state.auction!.bidderOrder.at(-1)).toBe(ann); // decliner may bid, last
    expect(events.map((e) => e.type)).toEqual(['property_declined', 'auction_started']);
    expect(availableActions(state, bob)).toEqual(['auction_bid', 'auction_pass', 'propose_trade', 'leave_game']);
    expect(availableActions(state, ann)).toEqual(['propose_trade', 'leave_game']);
  });

  it('auctions automatically when the player cannot afford the property', () => {
    const g = threePlayers();
    const poor = setPlayer(g.state, g.ann, { cash: 30 });
    const r = act(poor, g.ann, { type: 'roll_dice' }, [1, 2]);
    expect(r.state.phase).toBe('auction');
    expect(r.state.auction!.spaceIndex).toBe(3);
  });

  it('leaves the property unowned when auctions are off and the player cannot afford it', () => {
    const g = threePlayers({ auctionsEnabled: false });
    const poor = setPlayer(g.state, g.ann, { cash: 30 });
    const r = act(poor, g.ann, { type: 'roll_dice' }, [1, 2]);
    expect(r.state.phase).toBe('awaiting_end_turn');
    expect(owner(r.state, 3)).toBeNull();
  });
});

describe('bidding', () => {
  it('awards the property to the last bidder standing and charges the winning bid', () => {
    let { state, ann, bob, cy } = auctionOnBaltic();
    state = act(state, bob, { type: 'auction_bid', amount: 10 }).state;
    expect(state.auction!.currentBidderId).toBe(cy);
    state = act(state, cy, { type: 'auction_pass' }).state;
    state = act(state, ann, { type: 'auction_pass' }).state;
    expect(state.phase).toBe('awaiting_end_turn');
    expect(state.auction).toBeNull();
    expect(owner(state, 3)).toBe(bob);
    expect(cash(state, bob)).toBe(1490);
    // The turn still belongs to Ann
    expect(state.players[state.currentPlayerIndex]!.id).toBe(ann);
  });

  it('keeps bidding round the table until everyone else has dropped out', () => {
    let { state, ann, bob, cy } = auctionOnBaltic();
    state = act(state, bob, { type: 'auction_bid', amount: 50 }).state;
    state = act(state, cy, { type: 'auction_bid', amount: 80 }).state;
    state = act(state, ann, { type: 'auction_bid', amount: 90 }).state;
    expect(state.auction!.currentBidderId).toBe(bob); // back round to Bob
    state = act(state, bob, { type: 'auction_pass' }).state;
    expect(state.auction!.currentBidderId).toBe(cy); // Bob is skipped from now on
    state = act(state, cy, { type: 'auction_bid', amount: 100 }).state;
    expect(state.auction!.currentBidderId).toBe(ann);
    state = act(state, ann, { type: 'auction_pass' }).state;
    expect(owner(state, 3)).toBe(cy);
    expect(cash(state, cy)).toBe(1400);
    expect(cash(state, ann)).toBe(1500);
  });

  it('lets the decliner win the auction', () => {
    let { state, ann, bob, cy } = auctionOnBaltic();
    state = act(state, bob, { type: 'auction_pass' }).state;
    state = act(state, cy, { type: 'auction_pass' }).state;
    state = act(state, ann, { type: 'auction_bid', amount: 1 }).state;
    expect(owner(state, 3)).toBe(ann);
    expect(cash(state, ann)).toBe(1499);
  });

  it('leaves the property unowned if everyone passes', () => {
    let { state, ann, bob, cy, events } = auctionOnBaltic();
    state = act(state, bob, { type: 'auction_pass' }).state;
    state = act(state, cy, { type: 'auction_pass' }).state;
    const last = act(state, ann, { type: 'auction_pass' });
    expect(owner(last.state, 3)).toBeNull();
    expect(last.state.phase).toBe('awaiting_end_turn');
    expect(last.events.at(-1)).toEqual({ type: 'auction_unsold', spaceIndex: 3 });
    expect(events.length).toBe(2);
  });

  it('resumes the extra roll after an auction when doubles were rolled', () => {
    const g = threePlayers();
    // Doubles 1,1 -> space 2 (Community Chest), roll again 2,1 doubles? no: 2+... use 2,2 -> 6 Oriental
    let s = act(quietChest(g.state), g.ann, { type: 'roll_dice' }, [1, 1]).state;
    s = act(s, g.ann, { type: 'roll_dice' }, [2, 2]).state; // -> 6, doubles again
    s = act(s, g.ann, { type: 'decline_property' }).state;
    for (const id of [g.bob, g.cy, g.ann]) s = act(s, id, { type: 'auction_pass' }).state;
    expect(s.phase).toBe('awaiting_roll');
    expect(s.players[s.currentPlayerIndex]!.id).toBe(g.ann);
  });
});

describe('bid validation', () => {
  it('rejects bids that do not beat the current bid', () => {
    const { state, bob, cy } = auctionOnBaltic();
    const s = act(state, bob, { type: 'auction_bid', amount: 20 }).state;
    expect(() => act(s, cy, { type: 'auction_bid', amount: 20 })).toThrowError(/above the current bid/);
    expect(() => act(s, cy, { type: 'auction_bid', amount: 5 })).toThrowError(/above the current bid/);
  });

  it('rejects bids above the bidder\'s cash', () => {
    const { state, bob } = auctionOnBaltic();
    expect(() => act(state, bob, { type: 'auction_bid', amount: 1501 })).toThrowError(/more cash/);
  });

  it('rejects bids out of turn and other actions during an auction', () => {
    const { state, ann, bob } = auctionOnBaltic();
    expect(() => act(state, ann, { type: 'auction_bid', amount: 10 })).toThrowError(/your turn to bid/);
    expect(() => act(state, bob, { type: 'end_turn' })).toThrowError(/not allowed/);
    expect(() => act(state, ann, { type: 'roll_dice' })).toThrowError(/your turn to bid/);
  });

  it('only offers pass to a bidder who cannot afford to raise the bid', () => {
    let { state, bob, cy } = auctionOnBaltic();
    state = setPlayer(state, cy, { cash: 40 });
    state = act(state, bob, { type: 'auction_bid', amount: 40 }).state;
    expect(availableActions(state, cy)).toEqual(['auction_pass', 'propose_trade', 'leave_game']);
  });
});
