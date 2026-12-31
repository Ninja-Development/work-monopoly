import { currentPlayer, debtOf, getPlayer } from '../state.js';
import type { ActionResult, Debt, GameEvent, GameState, PlayerId } from '../types.js';
import { removeBidder, startAuction } from './auction.js';
import { inheritedInterest, lastPlayerStanding, liquidate } from './bankruptcy.js';
import { continueAfterDebts } from './debt.js';

/**
 * Debts that were owed to the leaver can't be paid to them any more: the bank collects instead
 * (so the debtor is no better off for it). A share of a "pay each player" debt that was theirs
 * simply disappears.
 */
function redirectDebtsOwedTo(debts: Debt[], leaverId: PlayerId): Debt[] {
  return debts.flatMap((d): Debt[] => {
    if (d.creditorId === leaverId) return [{ ...d, creditorId: null }];
    if (d.payees?.includes(leaverId)) {
      const rest = d.payees.filter((id) => id !== leaverId);
      const amount = Math.floor(d.amount / d.payees.length) * rest.length;
      return rest.length === 0 || amount === 0 ? [] : [{ ...d, payees: rest, amount }];
    }
    return [d];
  });
}

/**
 * A player leaves the game.
 *
 * In the lobby they are just removed. Once the game has started it is a forfeit, and works like
 * going bankrupt to the bank: their cash goes to the bank, buildings are sold back, Get Out of Jail
 * Free cards return to their decks, and their properties come back unmortgaged and are auctioned,
 * so other players can buy them (or they are simply released when auctions are off).
 *
 * Leaving can't be used to dodge a debt: a player who owes money when they leave is treated as
 * bankrupt to that creditor, who receives everything instead of the bank.
 *
 * Whatever the leaver was in the middle of is wound up: their place in an auction is withdrawn
 * (a standing high bid is voided), a purchase decision they faced goes to auction, and if it was
 * their turn it passes to the next player.
 */
export function leaveGame(state: GameState, playerId: PlayerId): ActionResult {
  if (state.phase === 'lobby') {
    return {
      state: { ...state, players: state.players.filter((p) => p.id !== playerId) },
      events: [{ type: 'player_left', playerId, creditorId: null, propertiesTransferred: [], cashTransferred: 0 }],
    };
  }

  const leaver = getPlayer(state, playerId);
  const wasTurnPlayer = currentPlayer(state).id === playerId;
  const debt = debtOf(state, playerId);
  const creditorId = debt?.creditorId ?? null;
  // The space they were deciding whether to buy: it goes to auction like any declined purchase.
  // An auction may have interrupted that decision, so look at the phase it will return to.
  const interrupted = state.auction?.resumePhase ?? state.phase;
  const undecided = interrupted === 'awaiting_buy_decision' && wasTurnPlayer ? leaver.position : null;

  const liq = liquidate({ ...state, debts: redirectDebtsOwedTo(state.debts, playerId) }, playerId, creditorId, debt?.payees ?? [], true);
  let next = liq.state;
  const events: GameEvent[] = [
    ...liq.events,
    { type: 'player_left', playerId, creditorId, propertiesTransferred: liq.transferred, cashTransferred: liq.cashTransferred },
  ];

  const over = lastPlayerStanding(next, events);
  if (over) return over;

  if (creditorId) {
    const interest = inheritedInterest(next, creditorId, liq.owned);
    next = interest.state;
    events.push(...interest.events);
  }

  const extraRoll = wasTurnPlayer ? false : next.extraRoll;
  const toAuction = next.options.auctionsEnabled
    ? [...(creditorId ? [] : liq.transferred), ...(undecided === null ? [] : [undecided])]
    : [];

  // Mid-auction: withdraw from it. The leaver's properties join the queue behind it.
  if (next.auction) {
    const queued = { ...next, extraRoll, pendingAuctions: [...next.pendingAuctions, ...toAuction] };
    const removed = removeBidder(queued, playerId);
    return { state: removed.state, events: [...events, ...removed.events] };
  }

  if (toAuction.length > 0) {
    const [first, ...rest] = toAuction;
    // If it was someone else's turn, return to what they were doing once the auctions are done.
    const resume = wasTurnPlayer || state.phase === 'resolving_debt' ? null : state.phase;
    const started = startAuction({ ...next, extraRoll, pendingAuctions: rest }, first!, resume);
    return { state: started.state, events: [...events, ...started.events] };
  }

  if (next.debts.length > 0) return { state: { ...next, extraRoll, phase: 'resolving_debt' }, events };
  if (wasTurnPlayer || state.phase === 'resolving_debt') return { state: continueAfterDebts({ ...next, extraRoll }), events };
  return { state: { ...next, extraRoll }, events };
}
