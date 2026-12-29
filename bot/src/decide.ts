import { auctionBid } from './bidding.js';
import { GROUPS, PROPERTIES } from './board.js';
import { RESERVE } from './bidding.js';
import { answerTrade, findOffer, promisedCash, type TradeOffer } from './trading.js';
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
  | { type: 'unmortgage'; spaceIndex: number }
  | { type: 'declare_bankruptcy' }
  | { type: 'build'; spaceIndex: number }
  | { type: 'end_turn' }
  | { type: 'propose_trade'; offer: TradeOffer }
  | { type: 'accept_trade'; tradeId: string }
  | { type: 'reject_trade'; tradeId: string };

/**
 * Picks the next move, or null when there is nothing to do (it is somebody else's turn, or the game has
 * not started or is over). It only ever picks from `availableActions` and `actionTargets`, which the engine
 * fills with exactly the legal actions, so the bot needs no rules of its own and cannot attempt an illegal move.
 *
 * The policy is the plainest one that keeps a game moving: buy what it lands on if it can afford it,
 * bid only for a property that finishes or adds to a set it owns, or stops someone else finishing theirs
 * (see bidding.ts), roll and end the turn, raise cash when in debt and give up only when there is nothing left to sell.
 * It answers a trade offered to it before anything else, and proposes trades to finish colour groups (see trading.ts).
 * It lifts its mortgages once it has cash to spare, because mortgaged properties earn no rent and a game full of them never ends.
 * It also builds when it has cash to spare, because a game where nobody builds never ends: rents stay too
 * small to bankrupt anyone, and the money just piles up.
 * It is a pure function so it can be tested without a server, and is the one place to make the bot smarter.
 */
/** What it costs to lift the mortgage on a space: the mortgage value (half the price) plus 10%, in whole dollars. */
export const unmortgageCost = (space: number): number => Math.ceil(((PROPERTIES[space]?.price ?? 0) * 55) / 100);

/**
 * Which mortgaged space to lift next, or null if it cannot afford any and keep its reserve. A property in a colour
 * group the bot owns outright comes first, since that is what lets it build. A mortgaged property earns no rent at
 * all, so a game full of them never ends: nobody pays anybody, and nobody goes bankrupt.
 */
function spaceToUnmortgage(view: GameView, myId: string, cash: number): number | null {
  const options = (view.actionTargets[myId]?.unmortgage_property ?? []).filter((s) => cash - unmortgageCost(s) >= RESERVE);
  const owns = (s: number) => {
    const group = PROPERTIES[s]?.group;
    return group !== undefined && GROUPS[group].every((i) => view.state.properties.find((p) => p.spaceIndex === i)?.ownerId === myId);
  };
  return options.find(owns) ?? options[0] ?? null;
}

/**
 * Where to build next, from the spaces the engine allows. The bot finishes one colour group before it starts another:
 * the bank has only 32 houses, and houses spread thinly over every set run out before any set can get a hotel (which
 * needs four houses on every street of the set). With none left, rents stay small and the game drags on. So it picks
 * the group with the most buildings already, then the dearer street, since its rent is bigger.
 */
function spaceToBuildOn(view: GameView, targets: readonly number[]): number | undefined {
  const buildingsIn = (space: number) => {
    const group = PROPERTIES[space]?.group;
    return group === undefined ? 0 : GROUPS[group].reduce((n, i) => n + (view.state.properties.find((p) => p.spaceIndex === i)?.buildings ?? 0), 0);
  };
  const price = (space: number) => PROPERTIES[space]?.price ?? 0;
  return [...targets].sort((a, b) => buildingsIn(b) - buildingsIn(a) || price(b) - price(a) || a - b)[0];
}

/** Build only when cash is above this, so a house never leaves the bot unable to pay the next rent. */
export const BUILD_ABOVE = 500;

export function decide(view: GameView, myId: string): Move | null {
  const { state } = view;
  if (state.phase === 'lobby' || state.phase === 'finished') return null;
  const can = new Set(view.availableActions[myId] ?? []);
  const targets = view.actionTargets[myId] ?? {};

  // An offer made to us comes first, one at a time. Answering at once matters: the proposer's cash can change
  // while we play our own turn (a card that makes them pay), and an offer that no longer holds is refused.
  const offered = state.trades.find((t) => t.toId === myId);
  if (offered && can.has('reject_trade')) {
    return answerTrade(state, myId, offered) === 'accept' && can.has('accept_trade')
      ? { type: 'accept_trade', tradeId: offered.id }
      : { type: 'reject_trade', tradeId: offered.id };
  }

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

      case 'awaiting_buy_decision': {
        // The engine offers a purchase if cash covers it, but cash promised in an open trade offer is not ours to spend:
        // the offer can be accepted at any moment, and the purchase would then fail. Declining sends it to auction.
        const me = state.players.find((p) => p.id === myId);
        const price = me ? PROPERTIES[me.position]?.price : undefined;
        const spendable = (me?.cash ?? 0) - promisedCash(state, myId);
        if (can.has('buy_property') && (price === undefined || spendable >= price)) return { type: 'buy' };
        return can.has('decline_property') ? { type: 'decline' } : null;
      }

      case 'awaiting_roll':
        if (can.has('use_jail_card')) return { type: 'use_jail_card' }; // free, so better than paying the fine
        return can.has('roll_dice') ? { type: 'roll' } : null;

      case 'awaiting_end_turn': {
        // Only the player whose turn it is has anything to do here. The engine lets everyone trade, mortgage and build at
        // any time, so without this every bot would propose at once: two bots that each hold one street of a group buy
        // the other's at the same moment, both accept, and they have swapped places for ever.
        if (!can.has('end_turn')) return null;
        // Trade first: finishing a colour group is what makes building possible. One offer at a time.
        if (can.has('propose_trade') && !state.trades.some((t) => t.fromId === myId)) {
          const offer = findOffer(state, myId);
          if (offer) return { type: 'propose_trade', offer };
        }
        // Cash offered in a trade that is still open is spoken for: spending it would make the offer fail.
        const cash = (state.players.find((p) => p.id === myId)?.cash ?? 0) - promisedCash(state, myId);
        // Lift mortgages while there is cash to spare: they earn nothing, and a set with one cannot be built on.
        const unmortgage = spaceToUnmortgage(view, myId, cash);
        if (unmortgage !== null) return { type: 'unmortgage', spaceIndex: unmortgage };
        const spot = spaceToBuildOn(view, targets.build ?? []); // the engine lists only spaces where the even-building rule allows one
        if (cash > BUILD_ABOVE && spot !== undefined) return { type: 'build', spaceIndex: spot };
        return can.has('end_turn') ? { type: 'end_turn' } : null;
      }

      default:
        return null;
    }
  })();
  if (main) return main;

  return null;
}
