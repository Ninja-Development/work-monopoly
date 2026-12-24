import type { ActionType, GameState, PlayerId } from '../types.js';
import { validateBuild, validateSellBuilding } from './building.js';
import { validateMortgage, validateUnmortgage } from './mortgage.js';
import { debtOf } from '../state.js';

/** Property-management actions, which take a `spaceIndex`. */
export const MANAGEMENT_ACTIONS = ['mortgage_property', 'unmortgage_property', 'build', 'sell_building'] as const;
export type ManagementAction = (typeof MANAGEMENT_ACTIONS)[number];

const VALIDATORS: Record<ManagementAction, (s: GameState, p: PlayerId, i: number) => unknown> = {
  mortgage_property: validateMortgage,
  unmortgage_property: validateUnmortgage,
  build: validateBuild,
  sell_building: validateSellBuilding,
};

export function isManagementAction(type: ActionType): type is ManagementAction {
  return (MANAGEMENT_ACTIONS as readonly string[]).includes(type);
}

/**
 * Why this kind of management isn't possible for the player right now, or null if it is.
 * As in the official rules, any player may manage their property at any time, not only on their
 * turn. The exceptions are about money: you can't spend while you owe a debt, and nothing can be
 * built while an auction is running.
 */
export function managementBlockReason(state: GameState, playerId: PlayerId, type: ManagementAction): string | null {
  if (state.phase === 'lobby' || state.phase === 'finished') return 'The game is not in progress';
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.bankrupt) return 'You are not in the game';
  if ((type === 'build' || type === 'unmortgage_property') && debtOf(state, playerId)) {
    return 'You cannot build or unmortgage while you owe a debt';
  }
  if (type === 'build' && state.phase === 'auction') return 'You cannot build while an auction is running';
  return null;
}

export function managementPhaseAllows(state: GameState, playerId: PlayerId, type: ManagementAction): boolean {
  return managementBlockReason(state, playerId, type) === null;
}

/** Space indices on which this action would currently succeed for the player. */
export function managementTargets(state: GameState, playerId: PlayerId, type: ManagementAction): number[] {
  if (!managementPhaseAllows(state, playerId, type)) return [];
  const targets: number[] = [];
  // Only properties the player owns can be targets, so skip the rest cheaply.
  for (const p of state.properties) {
    if (p.ownerId !== playerId) continue;
    try {
      VALIDATORS[type](state, playerId, p.spaceIndex);
      targets.push(p.spaceIndex);
    } catch {
      // Not a legal target.
    }
  }
  return targets;
}
