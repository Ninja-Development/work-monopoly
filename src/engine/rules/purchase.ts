import { BOARD, isOwnable } from '../data/board.js';
import { EngineError } from '../errors.js';
import { charge, currentPlayer, getProperty, updateProperty } from '../state.js';
import type { ActionResult, GameEvent, GameState } from '../types.js';
import { startAuction } from './auction.js';
import { nextPhase } from './phase.js';

function spaceUnderCurrentPlayer(state: GameState) {
  const player = currentPlayer(state);
  const space = BOARD[player.position]!;
  if (!isOwnable(space) || getProperty(state, space.index)?.ownerId) {
    throw new EngineError('INVALID_PHASE', 'There is no unowned property to buy here');
  }
  return { player, space };
}

export function buyProperty(state: GameState): ActionResult {
  const { player, space } = spaceUnderCurrentPlayer(state);
  if (player.cash < space.price) throw new EngineError('INSUFFICIENT_FUNDS', `${space.name} costs $${space.price}`);
  const paid = charge(state, player.id, null, space.price, `buy ${space.name}`);
  const next = updateProperty(paid.state, space.index, { ownerId: player.id });
  return {
    state: { ...next, phase: nextPhase(next) },
    events: [{ type: 'property_bought', playerId: player.id, spaceIndex: space.index, price: space.price }],
  };
}

export function declineProperty(state: GameState): ActionResult {
  const { player, space } = spaceUnderCurrentPlayer(state);
  const declined: GameEvent = { type: 'property_declined', playerId: player.id, spaceIndex: space.index };
  // A declined, unowned property must be auctioned (unless auctions are turned off).
  if (state.options.auctionsEnabled) {
    const started = startAuction(state, space.index);
    return { state: started.state, events: [declined, ...started.events] };
  }
  return { state: { ...state, phase: nextPhase(state) }, events: [declined] };
}
