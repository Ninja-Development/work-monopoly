import { DOUBLES_TO_JAIL } from '../data/options.js';
import type { RandomSource } from '../random.js';
import { currentPlayer } from '../state.js';
import type { ActionResult, GameEvent, GameState, PlayerId } from '../types.js';
import { resolveJailRoll, sendToJail } from './jail.js';
import { resolveLanding } from './landing.js';
import { moveForward } from './movement.js';

/** Handles roll_dice: doubles, jail, three-doubles rule, movement and landing. */
export function rollDice(state: GameState, playerId: PlayerId, random: RandomSource): ActionResult {
  const dice: [number, number] = [random.int(1, 6), random.int(1, 6)];
  const isDouble = dice[0] === dice[1];
  const total = dice[0] + dice[1];
  const events: GameEvent[] = [{ type: 'dice_rolled', playerId, dice, isDouble }];
  // The extra roll (if any) is consumed by this roll.
  let next: GameState = { ...state, lastRoll: dice, extraRoll: false };

  if (currentPlayer(next).inJail) {
    const outcome = resolveJailRoll(next, playerId, isDouble);
    events.push(...outcome.events);
    next = outcome.state;
    if (outcome.kind === 'stays') return { state: { ...next, phase: 'awaiting_end_turn' }, events };
    if (outcome.kind === 'forced_out' && outcome.debt) return { state: next, events };
  } else if (isDouble) {
    const doubles = next.consecutiveDoubles + 1;
    if (doubles >= DOUBLES_TO_JAIL) {
      const jailed = sendToJail(next, playerId, 'three_doubles');
      events.push(...jailed.events);
      return { state: { ...jailed.state, phase: 'awaiting_end_turn' }, events };
    }
    next = { ...next, consecutiveDoubles: doubles, extraRoll: true };
  } else {
    next = { ...next, consecutiveDoubles: 0 };
  }

  const moved = moveForward(next, playerId, total);
  events.push(...moved.events);
  const landed = resolveLanding(moved.state, total, random);
  events.push(...landed.events);
  return { state: landed.state, events };
}
