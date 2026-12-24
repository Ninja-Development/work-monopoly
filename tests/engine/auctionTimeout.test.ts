import { describe, expect, it } from 'vitest';
import { applyAction, auctionTurnDue, type Action, type GameState } from '../../src/engine/index.js';
import { fixedDice, startedGameN } from '../helpers.js';

const act = (s: GameState, id: string, a: Action, dice: number[] = []) => applyAction(s, id, a, fixedDice(...dice));

function bidding() {
  const { state, ids } = startedGameN(3);
  const [ann, bob, cy] = ids as [string, string, string];
  let s = act(state, ann, { type: 'roll_dice' }, [1, 2]).state;
  s = act(s, ann, { type: 'decline_property' }).state;
  return { s, ann, bob, cy };
}

describe('auction turn deadline (engine side)', () => {
  it('leaves the deadline empty whenever a new bidder\'s turn begins: the service owns the clock', () => {
    const { s, bob, cy } = bidding();
    expect(s.auction!.turnEndsAt).toBeNull();
    const stamped = { ...s, auction: { ...s.auction!, turnEndsAt: 5_000 } };
    // A bid hands the turn on, so the old deadline must be cleared for the new bidder
    const afterBid = act(stamped, bob, { type: 'auction_bid', amount: 10 }).state;
    expect(afterBid.auction).toMatchObject({ currentBidderId: cy, turnEndsAt: null });
    const afterPass = act(stamped, bob, { type: 'auction_pass' }).state;
    expect(afterPass.auction).toMatchObject({ currentBidderId: cy, turnEndsAt: null });
  });

  it('is due only for a running auction whose deadline has passed', () => {
    const { s } = bidding();
    const stamped = { ...s, auction: { ...s.auction!, turnEndsAt: 5_000 } };
    expect(auctionTurnDue(stamped, 4_999)).toBe(false);
    expect(auctionTurnDue(stamped, 5_000)).toBe(true);
    expect(auctionTurnDue(s, 1e12)).toBe(false); // no deadline: never due
    expect(auctionTurnDue({ ...stamped, phase: 'awaiting_roll', auction: null }, 1e12)).toBe(false);
  });

  it('keeps the current bidder\'s deadline when a different player leaves the auction', () => {
    const { s, bob, cy } = bidding();
    const stamped = { ...s, auction: { ...s.auction!, turnEndsAt: 5_000 } };
    const after = act(stamped, cy, { type: 'leave_game' }).state;
    expect(after.auction).toMatchObject({ currentBidderId: bob, turnEndsAt: 5_000 });
  });
});
