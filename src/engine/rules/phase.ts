import type { GameState } from '../types.js';

/** Phase to enter once the current space (or auction) is fully resolved. */
export function nextPhase(state: GameState): GameState['phase'] {
  return state.extraRoll ? 'awaiting_roll' : 'awaiting_end_turn';
}
