import { BOARD, isOwnable } from '../data/board.js';
import { EngineError } from '../errors.js';
import type { RandomSource } from '../random.js';
import { charge, currentPlayer, debtOf, distribute, getProperty, updatePlayer, updateProperty } from '../state.js';
import type { ActionResult, Debt, GameEvent, GameState, Money, PlayerId } from '../types.js';
import { leaveJail } from './jail.js';
import { resolveLanding } from './landing.js';
import { mortgageInterest, unmortgageCost } from './mortgage.js';
import { moveForward } from './movement.js';
import { nextPhase } from './phase.js';
import { advanceTurn } from './turnOrder.js';

/**
 * What the debtor must pay now. Usually the debt's amount. For inherited mortgages it is the 10%
 * interest on each, except those they choose to lift outright, which cost the mortgage value + 10%.
 */
export function amountDue(state: GameState, debt: Debt, unmortgage: number[] = []): Money {
  if (debt.kind !== 'inherited_mortgages') {
    if (unmortgage.length > 0) throw new EngineError('INVALID_PHASE', 'Only inherited mortgages can be lifted when paying a debt');
    return debt.amount;
  }
  if (new Set(unmortgage).size !== unmortgage.length) throw new EngineError('INVALID_PHASE', 'A property is listed twice');
  let total = 0;
  for (const index of debt.inherited ?? []) {
    const space = BOARD[index];
    if (!space || !isOwnable(space)) continue;
    total += unmortgage.includes(index) ? unmortgageCost(space) : mortgageInterest(space);
  }
  for (const index of unmortgage) {
    const prop = getProperty(state, index);
    if (!debt.inherited?.includes(index) || prop?.ownerId !== debt.debtorId || !prop.mortgaged) {
      throw new EngineError('NOT_MORTGAGED', `Space ${index} is not one of your inherited mortgaged properties`);
    }
  }
  return total;
}

/**
 * Pays the player's outstanding debt from cash and resumes whatever the debt interrupted:
 * landing on a space (rent or tax), leaving jail after the forced fine, or play continuing.
 * While in debt the player can raise cash by mortgaging, selling buildings or trading first.
 */
export function payDebt(state: GameState, playerId: PlayerId, random: RandomSource, unmortgage: number[] = []): ActionResult {
  const debt = debtOf(state, playerId);
  if (state.phase !== 'resolving_debt' || !debt) throw new EngineError('INVALID_PHASE', 'You have no debt to pay');
  const due = amountDue(state, debt, unmortgage);
  if (state.players.find((p) => p.id === playerId)!.cash < due) {
    throw new EngineError('INSUFFICIENT_FUNDS', `You owe $${due}: mortgage property, sell buildings or trade, or declare bankruptcy`);
  }

  const events: GameEvent[] = [];
  let next: GameState = { ...state, debts: state.debts.filter((d) => d !== debt) };

  if (debt.kind === 'inherited_mortgages') {
    next = updatePlayer(next, playerId, (p) => ({ ...p, cash: p.cash - due }));
    for (const index of unmortgage) {
      next = updateProperty(next, index, { mortgaged: false });
      const space = BOARD[index]!;
      if (isOwnable(space)) events.push({ type: 'property_unmortgaged', playerId, spaceIndex: index, cost: unmortgageCost(space) });
    }
    events.push({ type: 'cash_paid', playerId, amount: due, toIds: [], reason: debt.reason });
  } else if (debt.payees) {
    // A debt split between several players (a "pay each player" card) is divided equally.
    next = distribute(next, playerId, debt.payees, debt.amount / debt.payees.length);
  } else {
    next = charge(next, playerId, debt.creditorId, debt.amount, debt.reason).state;
  }
  return resume(next, debt, events, random);
}

/** Carries on once a debt is paid: after the last one, the interrupted flow continues. */
export function resume(state: GameState, debt: Debt, events: GameEvent[], random: RandomSource): ActionResult {
  const playerId = debt.debtorId;
  let next = state;

  switch (debt.kind) {
    case 'rent':
      events.push({ type: 'rent_paid', fromId: playerId, toId: debt.creditorId!, spaceIndex: debt.spaceIndex!, amount: debt.amount });
      break;
    case 'tax':
      if (next.options.freeParkingJackpot) next = { ...next, freeParkingPot: next.freeParkingPot + debt.amount };
      events.push({ type: 'tax_paid', playerId, spaceIndex: debt.spaceIndex!, amount: debt.amount });
      break;
    case 'card':
    case 'collect_each':
      events.push({
        type: 'cash_paid',
        playerId,
        amount: debt.amount,
        toIds: debt.payees ?? (debt.creditorId ? [debt.creditorId] : []),
        reason: debt.reason,
      });
      break;
    default:
      break;
  }

  // Other players may still owe money (the birthday card); play waits until all are settled.
  if (next.debts.length > 0) return { state: next, events };

  if (debt.kind === 'jail_fine') {
    // The third failed roll forces the fine, then the player moves by that roll.
    events.push({ type: 'fine_paid', playerId, amount: debt.amount }, { type: 'left_jail', playerId, method: 'forced_fine' });
    next = leaveJail(next, playerId);
    const total = (next.lastRoll?.[0] ?? 0) + (next.lastRoll?.[1] ?? 0);
    const moved = moveForward(next, playerId, total);
    const landed = resolveLanding(moved.state, total, random);
    return { state: landed.state, events: [...events, ...moved.events, ...landed.events] };
  }
  return { state: continueAfterDebts(next), events };
}

/**
 * Where play goes once nobody owes anything: the next player's turn if the player whose turn it
 * was has gone bankrupt, otherwise on with the current turn.
 */
export function continueAfterDebts(state: GameState): GameState {
  if (currentPlayer(state).bankrupt) return advanceTurn(state);
  return { ...state, phase: nextPhase(state) };
}
