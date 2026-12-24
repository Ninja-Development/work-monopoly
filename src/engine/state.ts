import { EngineError } from './errors.js';
import type { Debt, DebtKind, GameEvent, GameState, Money, Player, PlayerId, PropertyState } from './types.js';

export function getPlayer(state: GameState, id: PlayerId): Player {
  const p = state.players.find((x) => x.id === id);
  if (!p) throw new EngineError('PLAYER_NOT_FOUND', 'Unknown player');
  return p;
}

export function currentPlayer(state: GameState): Player {
  const p = state.players[state.currentPlayerIndex];
  if (!p) throw new EngineError('PLAYER_NOT_FOUND', 'No current player');
  return p;
}

export function updatePlayer(state: GameState, id: PlayerId, fn: (p: Player) => Player): GameState {
  return { ...state, players: state.players.map((p) => (p.id === id ? fn(p) : p)) };
}

export function getProperty(state: GameState, spaceIndex: number): PropertyState | undefined {
  return state.properties.find((p) => p.spaceIndex === spaceIndex);
}

export function updateProperty(state: GameState, spaceIndex: number, patch: Partial<PropertyState>): GameState {
  return { ...state, properties: state.properties.map((p) => (p.spaceIndex === spaceIndex ? { ...p, ...patch } : p)) };
}

/** The player's outstanding debt, if they owe one. */
export function debtOf(state: GameState, playerId: PlayerId): Debt | undefined {
  return state.debts.find((d) => d.debtorId === playerId);
}

/**
 * Cash the player is free to spend. While they hold the winning bid in an auction, that much cash
 * is committed: it can't be spent on building, unmortgaging, trades or interest, or they could not
 * pay for what they have won.
 */
export function spendableCash(state: GameState, playerId: PlayerId): Money {
  const cash = getPlayer(state, playerId).cash;
  const a = state.phase === 'auction' ? state.auction : null;
  return a && a.highBidderId === playerId ? cash - a.highBid : cash;
}

/** Throws unless the player can spend `amount` without breaking a commitment. */
export function requireSpendable(state: GameState, playerId: PlayerId, amount: Money, what: string): void {
  const player = getPlayer(state, playerId);
  if (player.cash < amount) throw new EngineError('INSUFFICIENT_FUNDS', `${what} costs $${amount}`);
  if (spendableCash(state, playerId) < amount) {
    throw new EngineError('INSUFFICIENT_FUNDS', `${what} costs $${amount}, but your cash is tied up in your winning bid`);
  }
}

export interface ChargeResult {
  state: GameState;
  events: GameEvent[];
  /** False when the debtor can't afford it; the game then enters 'resolving_debt'. */
  paid: boolean;
}

const NO_DETAILS = { spaceIndex: null, inherited: null, payees: null } as const;

/** Adds a debt and makes sure the game is in 'resolving_debt'. */
export function addDebt(state: GameState, debt: Debt): { state: GameState; events: GameEvent[] } {
  return {
    state: { ...state, phase: 'resolving_debt', debts: [...state.debts, debt] },
    events: [{ type: 'debt_incurred', debtorId: debt.debtorId, creditorId: debt.creditorId, amount: debt.amount, reason: debt.reason }],
  };
}

/**
 * Moves money from debtor to creditor (null = bank). If the debtor can't pay
 * from cash, nothing moves and the game enters 'resolving_debt'.
 * The debtor then raises cash, then `pay_debt`, or `declare_bankruptcy` (rules/debt.ts).
 */
export function charge(
  state: GameState,
  debtorId: PlayerId,
  creditorId: PlayerId | null,
  amount: Money,
  reason: string,
  kind: DebtKind = 'other',
  spaceIndex: number | null = null,
): ChargeResult {
  const debtor = getPlayer(state, debtorId);
  if (debtor.cash < amount) {
    const added = addDebt(state, { debtorId, creditorId, amount, reason, kind, ...NO_DETAILS, spaceIndex });
    return { ...added, paid: false };
  }
  let next = updatePlayer(state, debtorId, (p) => ({ ...p, cash: p.cash - amount }));
  if (creditorId) next = updatePlayer(next, creditorId, (p) => ({ ...p, cash: p.cash + amount }));
  return { state: next, events: [], paid: true };
}

/**
 * Pays `perPayee` to each of the given players (a card such as "pay each player $50").
 * If the debtor can't cover the total, nothing moves and the game enters 'resolving_debt'
 * with a single debt split between the payees.
 */
export function chargeEach(
  state: GameState,
  debtorId: PlayerId,
  payees: PlayerId[],
  perPayee: Money,
  reason: string,
): ChargeResult {
  const total = perPayee * payees.length;
  const debtor = getPlayer(state, debtorId);
  if (debtor.cash < total) {
    const added = addDebt(state, {
      debtorId,
      creditorId: null,
      amount: total,
      reason,
      kind: 'card',
      ...NO_DETAILS,
      payees,
    });
    return { ...added, paid: false };
  }
  return { state: distribute(state, debtorId, payees, perPayee), events: [], paid: true };
}

/** Moves `perPayee` from the debtor to each payee. The caller has checked affordability. */
export function distribute(state: GameState, debtorId: PlayerId, payees: PlayerId[], perPayee: Money): GameState {
  let next = updatePlayer(state, debtorId, (p) => ({ ...p, cash: p.cash - perPayee * payees.length }));
  for (const id of payees) next = updatePlayer(next, id, (p) => ({ ...p, cash: p.cash + perPayee }));
  return next;
}
