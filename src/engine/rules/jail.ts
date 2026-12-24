import { JAIL_FINE, JAIL_POSITION, MAX_JAIL_TURNS } from '../data/options.js';
import { EngineError } from '../errors.js';
import { charge, getPlayer, updatePlayer } from '../state.js';
import type { ActionResult, GameEvent, GameState, PlayerId } from '../types.js';
import { returnJailCards } from './decks.js';

export function sendToJail(state: GameState, playerId: PlayerId, reason: 'go_to_jail_space' | 'three_doubles' | 'card'): ActionResult {
  const from = getPlayer(state, playerId).position;
  const next = updatePlayer(state, playerId, (p) => ({ ...p, position: JAIL_POSITION, inJail: true, jailTurns: 0 }));
  const events: GameEvent[] = [
    { type: 'player_moved', playerId, from, to: JAIL_POSITION },
    { type: 'sent_to_jail', playerId, reason },
  ];
  // Going to jail ends the turn immediately; no extra roll even after doubles.
  return { state: { ...next, extraRoll: false, consecutiveDoubles: 0 }, events };
}

export function leaveJail(state: GameState, playerId: PlayerId): GameState {
  return updatePlayer(state, playerId, (p) => ({ ...p, inJail: false, jailTurns: 0 }));
}

export function payJailFine(state: GameState, playerId: PlayerId): ActionResult {
  const p = getPlayer(state, playerId);
  if (!p.inJail) throw new EngineError('INVALID_PHASE', 'Player is not in jail');
  if (p.cash < JAIL_FINE) throw new EngineError('INSUFFICIENT_FUNDS', `The fine is $${JAIL_FINE}`);
  const paid = charge(state, playerId, null, JAIL_FINE, 'jail fine');
  return {
    state: leaveJail(paid.state, playerId),
    events: [{ type: 'fine_paid', playerId, amount: JAIL_FINE }, { type: 'left_jail', playerId, method: 'fine' }],
  };
}

export function useJailCard(state: GameState, playerId: PlayerId): ActionResult {
  const p = getPlayer(state, playerId);
  if (!p.inJail) throw new EngineError('INVALID_PHASE', 'Player is not in jail');
  if (p.getOutOfJailCards < 1) throw new EngineError('INVALID_PHASE', 'No Get Out of Jail Free card');
  // The card goes back to the bottom of the deck it came from.
  const returned = returnJailCards(state, playerId, 1);
  const next = updatePlayer(returned.state, playerId, (x) => ({ ...x, getOutOfJailCards: x.getOutOfJailCards - 1 }));
  return {
    state: leaveJail(next, playerId),
    events: [...returned.events, { type: 'left_jail', playerId, method: 'card' }],
  };
}

export type JailRollOutcome =
  | { kind: 'escaped'; state: GameState; events: GameEvent[] }
  | { kind: 'forced_out'; state: GameState; events: GameEvent[]; debt: boolean }
  | { kind: 'stays'; state: GameState; events: GameEvent[] };

/** Applies a dice roll to a jailed player. Doubles free them; the third failure forces the fine. */
export function resolveJailRoll(state: GameState, playerId: PlayerId, isDouble: boolean): JailRollOutcome {
  if (isDouble) {
    return {
      kind: 'escaped',
      state: { ...leaveJail(state, playerId), consecutiveDoubles: 0, extraRoll: false },
      events: [{ type: 'left_jail', playerId, method: 'doubles' }],
    };
  }
  const turns = getPlayer(state, playerId).jailTurns + 1;
  if (turns < MAX_JAIL_TURNS) {
    return { kind: 'stays', state: updatePlayer(state, playerId, (p) => ({ ...p, jailTurns: turns })), events: [] };
  }
  const paid = charge(state, playerId, null, JAIL_FINE, 'jail fine', 'jail_fine');
  if (!paid.paid) return { kind: 'forced_out', state: paid.state, events: paid.events, debt: true };
  return {
    kind: 'forced_out',
    state: leaveJail(paid.state, playerId),
    events: [{ type: 'fine_paid', playerId, amount: JAIL_FINE }, { type: 'left_jail', playerId, method: 'forced_fine' }],
    debt: false,
  };
}
