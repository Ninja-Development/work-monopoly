import { BOARD, isOwnable } from '../data/board.js';
import { EngineError } from '../errors.js';
import { addDebt, currentPlayer, debtOf, getPlayer, updatePlayer } from '../state.js';
import type { ActionResult, GameEvent, GameState, Money, PlayerId, PropertyState } from '../types.js';
import { startAuction } from './auction.js';
import { continueAfterDebts } from './debt.js';
import { returnJailCards, transferJailCards } from './decks.js';
import { mortgageInterest } from './mortgage.js';
import { pruneInvalidTrades } from './trade.js';
import { finalPlacements } from './standings.js';

const HOTEL = 5;

export interface Liquidation {
  state: GameState;
  /** Events from the hand-over itself (returned jail cards, cancelled trades), not the headline event. */
  events: GameEvent[];
  /** The properties the player owned, as they were before the hand-over. */
  owned: PropertyState[];
  transferred: number[];
  cashTransferred: Money;
}

/**
 * Takes everything from a player who is out of the game (bankrupt, or who left) and hands it on:
 *  - Buildings are sold back to the bank at half price (the proceeds count as cash).
 *  - To a player: all cash, properties (mortgages stay in place) and Get Out of Jail Free cards go
 *    to that player.
 *  - To the bank: properties return unmortgaged, ready to be auctioned; cards return to their decks.
 *  - To several players at once (a "pay each player" card): the official rules don't say. Cash is
 *    shared equally between them and the properties go to the bank, as if the bank were owed.
 * The player is marked bankrupt (out of the game), and trades that can no longer happen are cancelled.
 * The caller decides what happens next: this does not touch the phase.
 */
export function liquidate(
  state: GameState,
  playerId: PlayerId,
  creditorId: PlayerId | null,
  payees: PlayerId[],
  left: boolean,
): Liquidation {
  const debtor = getPlayer(state, playerId);
  const owned = state.properties.filter((p) => p.ownerId === playerId);

  // 1. Sell every building back to the bank, and return any building credits.
  let refund: Money = 0;
  const bank = {
    houses: state.bank.houses + debtor.buildingCredits.houses,
    hotels: state.bank.hotels + debtor.buildingCredits.hotels,
  };
  for (const prop of owned) {
    const space = BOARD[prop.spaceIndex];
    if (prop.buildings === 0 || space?.kind !== 'street') continue;
    refund += (prop.buildings * space.houseCost) / 2;
    if (prop.buildings === HOTEL) bank.hotels += 1;
    else bank.houses += prop.buildings;
  }
  const cashAvailable = debtor.cash + refund;

  // 2. Hand over properties, cash and cards.
  const properties: PropertyState[] = state.properties.map((p) => {
    if (p.ownerId !== playerId) return p;
    const cleared = { ...p, buildings: 0 };
    return creditorId ? { ...cleared, ownerId: creditorId } : { ...cleared, ownerId: null, mortgaged: false };
  });
  const transferred = owned.map((p) => p.spaceIndex).sort((a, b) => a - b);

  let next: GameState = { ...state, bank, properties, debts: state.debts.filter((d) => d.debtorId !== playerId) };
  let cashTransferred = 0;
  const events: GameEvent[] = [];

  if (creditorId) {
    next = updatePlayer(next, creditorId, (c) => ({
      ...c,
      cash: c.cash + cashAvailable,
      getOutOfJailCards: c.getOutOfJailCards + debtor.getOutOfJailCards,
    }));
    next = transferJailCards(next, playerId, creditorId);
    cashTransferred = cashAvailable;
  } else {
    const returned = returnJailCards(next, playerId);
    next = returned.state;
    events.push(...returned.events);
    if (payees.length > 0) {
      const share = Math.floor(cashAvailable / payees.length); // any odd dollars go to the bank
      for (const id of payees) next = updatePlayer(next, id, (p) => ({ ...p, cash: p.cash + share }));
      cashTransferred = share * payees.length;
    }
  }
  next = updatePlayer(next, playerId, (p) => ({
    ...p,
    cash: 0,
    bankrupt: true,
    left: p.left || left,
    inJail: false,
    jailTurns: 0,
    getOutOfJailCards: 0,
    buildingCredits: { houses: 0, hotels: 0 },
  }));

  next = { ...next, eliminated: [...(next.eliminated ?? []), playerId] }; // `?? []`: games saved before this was recorded
  // Pending trades involving this player, or the assets they just gave up, are void.
  const pruned = pruneInvalidTrades(next);
  return { state: pruned.state, events: [...events, ...pruned.events], owned, transferred, cashTransferred };
}

/** If only one player is left in the game, the game is over and they win. */
export function lastPlayerStanding(state: GameState, events: GameEvent[]): ActionResult | null {
  const remaining = state.players.filter((p) => !p.bankrupt);
  if (remaining.length !== 1) return null;
  const winner = remaining[0]!;
  const placements = finalPlacements(state, winner.id);
  return {
    state: { ...state, phase: 'finished', winnerId: winner.id, placements, extraRoll: false, pendingAuctions: [], debts: [], auction: null },
    events: [...events, { type: 'game_over', winnerId: winner.id, placements }],
  };
}

/** A player who inherits mortgaged properties owes the bank 10% interest on each (see rules-decisions.md). */
export function inheritedInterest(state: GameState, creditorId: PlayerId, owned: PropertyState[]): ActionResult {
  const inherited = owned.filter((p) => p.mortgaged).map((p) => p.spaceIndex).sort((a, b) => a - b);
  if (inherited.length === 0) return { state, events: [] };
  const interest = inherited.reduce((sum, i) => {
    const space = BOARD[i]!;
    return sum + (isOwnable(space) ? mortgageInterest(space) : 0);
  }, 0);
  return addDebt(state, {
    debtorId: creditorId,
    creditorId: null,
    amount: interest,
    reason: 'interest on mortgaged properties received',
    kind: 'inherited_mortgages',
    spaceIndex: null,
    payees: null,
    inherited,
  });
}

/**
 * The debtor gives up (see `liquidate` for where everything goes). A creditor who receives
 * mortgaged properties owes the bank interest on them, as a debt they settle with `pay_debt`.
 * If one player remains, the game is over. Otherwise play carries on.
 */
export function declareBankruptcy(state: GameState, playerId: PlayerId): ActionResult {
  const debt = debtOf(state, playerId);
  if (state.phase !== 'resolving_debt' || !debt) {
    throw new EngineError('INVALID_PHASE', 'You can only declare bankruptcy when you owe a debt you cannot pay');
  }
  const creditorId = debt.creditorId;
  const wasTurnPlayer = currentPlayer(state).id === playerId;

  const liq = liquidate(state, playerId, creditorId, debt.payees ?? [], false);
  let next = liq.state;
  const events: GameEvent[] = [
    ...liq.events,
    { type: 'player_bankrupt', playerId, creditorId, propertiesTransferred: liq.transferred, cashTransferred: liq.cashTransferred },
  ];

  const over = lastPlayerStanding(next, events);
  if (over) return over;

  if (creditorId) {
    const interest = inheritedInterest(next, creditorId, liq.owned);
    next = interest.state;
    events.push(...interest.events);
  }

  // The bank takes the properties: auction them one after another.
  const extraRoll = wasTurnPlayer ? false : next.extraRoll;
  if (!creditorId && next.options.auctionsEnabled && liq.transferred.length > 0) {
    const [first, ...rest] = liq.transferred;
    const started = startAuction({ ...next, extraRoll, pendingAuctions: rest }, first!);
    return { state: started.state, events: [...events, ...started.events] };
  }

  if (next.debts.length > 0) return { state: { ...next, extraRoll, phase: 'resolving_debt' }, events };
  return { state: continueAfterDebts({ ...next, extraRoll }), events };
}
