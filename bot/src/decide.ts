import { auctionBid } from './bidding.js';
import type { GameView } from './types.js';

/** One thing the bot can do. Each maps onto one call of the client. */
export type Move =
  | { type: 'roll' }
  | { type: 'use_jail_card' }
  | { type: 'buy' }
  | { type: 'decline' }
  | { type: 'bid'; amount: number }
  | { type: 'pass_auction' }
  | { type: 'pay_debt' }
  | { type: 'sell_building'; spaceIndex: number }
  | { type: 'mortgage'; spaceIndex: number }
  | { type: 'declare_bankruptcy' }
  | { type: 'build'; spaceIndex: number }
  | { type: 'end_turn' }
  | { type: 'reject_trade'; tradeId: string };

/**
 * Picks the next move, or null when there is nothing to do (it is somebody else's turn, or the game has
 * not started or is over). It only ever picks from `availableActions` and `actionTargets`, which the engine
 * fills with exactly the legal actions, so the bot needs no rules of its own and cannot attempt an illegal move.
 *
 * The policy is the plainest one that keeps a game moving: buy what it lands on if it can afford it,
 * bid only for a property that finishes or adds to a set it owns, or stops someone else finishing theirs
 * (see bidding.ts), roll and end the turn, raise cash when in debt and give up only when there is nothing left to sell.
 * It also builds when it has cash to spare, because a game where nobody builds never ends: rents stay too
 * small to bankrupt anyone, and the money just piles up.
 * It is a pure function so it can be tested without a server, and is the one place to make the bot smarter.
 */
/** Build only when cash is above this, so a house never leaves the bot unable to pay the next rent. */
export const BUILD_ABOVE = 500;

export function decide(view: GameView, myId: string): Move | null {
  const { state } = view;
  if (state.phase === 'lobby' || state.phase === 'finished') return null;
  const can = new Set(view.availableActions[myId] ?? []);
  const targets = view.actionTargets[myId] ?? {};

  const main = ((): Move | null => {
    switch (state.phase) {
      case 'auction': {
        if (!can.has('auction_pass')) return null; // not our turn to bid
        const amount = can.has('auction_bid') ? auctionBid(state, myId) : null;
        return amount === null ? { type: 'pass_auction' } : { type: 'bid', amount };
      }

      case 'resolving_debt': {
        if (can.has('pay_debt')) return { type: 'pay_debt' };
        // Cannot pay yet: sell buildings first (mortgaging needs the set to be bare), then mortgage.
        const sell = targets.sell_building?.[0];
        if (sell !== undefined) return { type: 'sell_building', spaceIndex: sell };
        const mortgage = targets.mortgage_property?.[0];
        if (mortgage !== undefined) return { type: 'mortgage', spaceIndex: mortgage };
        return can.has('declare_bankruptcy') ? { type: 'declare_bankruptcy' } : null;
      }

      case 'awaiting_buy_decision':
        if (can.has('buy_property')) return { type: 'buy' };
        return can.has('decline_property') ? { type: 'decline' } : null;

      case 'awaiting_roll':
        if (can.has('use_jail_card')) return { type: 'use_jail_card' }; // free, so better than paying the fine
        return can.has('roll_dice') ? { type: 'roll' } : null;

      case 'awaiting_end_turn': {
        const cash = state.players.find((p) => p.id === myId)?.cash ?? 0;
        const spot = targets.build?.[0]; // the engine lists only spaces where the even-building rule allows one
        if (cash > BUILD_ABOVE && spot !== undefined) return { type: 'build', spaceIndex: spot };
        return can.has('end_turn') ? { type: 'end_turn' } : null;
      }

      default:
        return null;
    }
  })();
  if (main) return main;

  // Nothing to do on the board: answer any trade offered to us, so offers do not pile up until they expire.
  if (can.has('reject_trade')) {
    const offer = state.trades.find((t) => t.toId === myId);
    if (offer) return { type: 'reject_trade', tradeId: offer.id };
  }
  return null;
}
