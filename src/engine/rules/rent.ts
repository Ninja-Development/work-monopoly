import { BOARD, spacesInGroup, type OwnableSpace } from '../data/board.js';
import { RAILROAD_RENTS, UTILITY_MULTIPLIERS } from '../data/options.js';
import { getProperty } from '../state.js';
import type { GameState, Money, PlayerId } from '../types.js';

export function countOwned(state: GameState, ownerId: PlayerId, kind: 'railroad' | 'utility'): number {
  return BOARD.filter((s) => s.kind === kind && getProperty(state, s.index)?.ownerId === ownerId).length;
}

/** True when the owner holds every street in the colour group. */
export function ownsFullSet(state: GameState, ownerId: PlayerId, space: Extract<OwnableSpace, { kind: 'street' }>): boolean {
  return spacesInGroup(space.group).every((s) => getProperty(state, s.index)?.ownerId === ownerId);
}

/**
 * Rent owed for landing on an owned space. Returns 0 for mortgaged or unowned.
 * `diceTotal` is only used for utilities.
 * Rule decision: a full set doubles unimproved rent only if no street in the set is mortgaged.
 */
export function calculateRent(state: GameState, space: OwnableSpace, diceTotal: number): Money {
  const prop = getProperty(state, space.index);
  if (!prop?.ownerId || prop.mortgaged) return 0;
  const owner = prop.ownerId;

  switch (space.kind) {
    case 'railroad': {
      const n = countOwned(state, owner, 'railroad');
      return RAILROAD_RENTS[n - 1] ?? 0;
    }
    case 'utility': {
      const n = countOwned(state, owner, 'utility');
      const mult = UTILITY_MULTIPLIERS[n - 1] ?? 0;
      return mult * diceTotal;
    }
    case 'street': {
      const base = space.rents[prop.buildings] ?? 0;
      if (prop.buildings > 0) return base;
      const set = spacesInGroup(space.group);
      const full = ownsFullSet(state, owner, space);
      const anyMortgaged = set.some((s) => getProperty(state, s.index)?.mortgaged);
      return full && !anyMortgaged ? base * 2 : base;
    }
  }
}
