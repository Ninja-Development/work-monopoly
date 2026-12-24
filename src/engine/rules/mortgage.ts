import { BOARD, isOwnable, mortgageValue, spacesInGroup, type OwnableSpace } from '../data/board.js';
import { UNMORTGAGE_INTEREST_PERCENT } from '../data/options.js';
import { EngineError } from '../errors.js';
import { debtOf, getProperty, requireSpendable, updatePlayer, updateProperty } from '../state.js';
import type { ActionResult, GameState, Money, PlayerId, PropertyState } from '../types.js';

/** Cost to lift a mortgage: mortgage value + 10% interest, rounded up to a whole dollar. */
export function unmortgageCost(space: OwnableSpace): Money {
  const value = mortgageValue(space);
  return Math.floor((value * (100 + UNMORTGAGE_INTEREST_PERCENT) + 99) / 100);
}

/** Interest due on a mortgaged property when it changes hands: 10% of the mortgage value, rounded up. */
export function mortgageInterest(space: OwnableSpace): Money {
  return Math.floor((mortgageValue(space) * UNMORTGAGE_INTEREST_PERCENT + 99) / 100);
}

function ownedProperty(state: GameState, playerId: PlayerId, spaceIndex: number): { space: OwnableSpace; prop: PropertyState } {
  const space = BOARD[spaceIndex];
  const prop = getProperty(state, spaceIndex);
  if (!space || !isOwnable(space) || !prop) throw new EngineError('NOT_OWNER', 'That space is not a property');
  if (prop.ownerId !== playerId) throw new EngineError('NOT_OWNER', `You do not own ${space.name}`);
  return { space, prop };
}

export function validateMortgage(state: GameState, playerId: PlayerId, spaceIndex: number): OwnableSpace {
  const { space, prop } = ownedProperty(state, playerId, spaceIndex);
  if (prop.mortgaged) throw new EngineError('ALREADY_MORTGAGED', `${space.name} is already mortgaged`);
  // Buildings anywhere in the colour group must be sold first.
  if (space.kind === 'street') {
    const hasBuildings = spacesInGroup(space.group).some((s) => (getProperty(state, s.index)?.buildings ?? 0) > 0);
    if (hasBuildings) throw new EngineError('HAS_BUILDINGS', 'Sell all buildings in this colour group before mortgaging');
  }
  return space;
}

export function validateUnmortgage(state: GameState, playerId: PlayerId, spaceIndex: number): OwnableSpace {
  const { space, prop } = ownedProperty(state, playerId, spaceIndex);
  if (!prop.mortgaged) throw new EngineError('NOT_MORTGAGED', `${space.name} is not mortgaged`);
  if (debtOf(state, playerId)) throw new EngineError('INVALID_PHASE', 'You cannot unmortgage while you owe a debt');
  requireSpendable(state, playerId, unmortgageCost(space), 'Lifting the mortgage');
  return space;
}

export function mortgageProperty(state: GameState, playerId: PlayerId, spaceIndex: number): ActionResult {
  const space = validateMortgage(state, playerId, spaceIndex);
  const amount = mortgageValue(space);
  const next = updateProperty(
    updatePlayer(state, playerId, (p) => ({ ...p, cash: p.cash + amount })),
    spaceIndex,
    { mortgaged: true },
  );
  return { state: next, events: [{ type: 'property_mortgaged', playerId, spaceIndex, amount }] };
}

export function unmortgageProperty(state: GameState, playerId: PlayerId, spaceIndex: number): ActionResult {
  const space = validateUnmortgage(state, playerId, spaceIndex);
  const cost = unmortgageCost(space);
  const next = updateProperty(
    updatePlayer(state, playerId, (p) => ({ ...p, cash: p.cash - cost })),
    spaceIndex,
    { mortgaged: false },
  );
  return { state: next, events: [{ type: 'property_unmortgaged', playerId, spaceIndex, cost }] };
}
