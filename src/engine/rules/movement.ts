import { BOARD_SIZE, GO_SALARY } from '../data/options.js';
import { updatePlayer, getPlayer } from '../state.js';
import type { GameEvent, GameState, PlayerId } from '../types.js';

/** Moves a player forward `steps` spaces, paying the Go salary if they pass or land on Go. */
export function moveForward(state: GameState, playerId: PlayerId, steps: number): { state: GameState; events: GameEvent[] } {
  const from = getPlayer(state, playerId).position;
  const raw = from + steps;
  const to = raw % BOARD_SIZE;
  const events: GameEvent[] = [{ type: 'player_moved', playerId, from, to }];
  const passedGo = raw >= BOARD_SIZE;
  if (passedGo) events.push({ type: 'passed_go', playerId, amount: GO_SALARY });
  const next = updatePlayer(state, playerId, (p) => ({
    ...p,
    position: to,
    cash: p.cash + (passedGo ? GO_SALARY : 0),
  }));
  return { state: next, events };
}
