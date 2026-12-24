import type { GameState } from '../types.js';

/** Passes the turn to the next player still in the game. */
export function advanceTurn(state: GameState): GameState {
  const n = state.players.length;
  let next = state.currentPlayerIndex;
  do {
    next = (next + 1) % n;
  } while (state.players[next]?.bankrupt);
  return {
    ...state,
    currentPlayerIndex: next,
    phase: 'awaiting_roll',
    consecutiveDoubles: 0,
    extraRoll: false,
    debts: [],
  };
}
