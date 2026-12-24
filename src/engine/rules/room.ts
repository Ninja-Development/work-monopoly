import { MIN_PLAYERS } from '../data/options.js';
import type { GameState } from '../types.js';

/**
 * Room rules: a lobby waits for players, then counts down to the start.
 *  - fewer than 2 players: wait, no countdown;
 *  - a player joins and there are at least 2: (re)start the countdown from its full length, so every
 *    newcomer gets the same wait (a 3rd player joining resets it);
 *  - the room is full: start immediately;
 *  - a player leaves: the deadline is not extended, but with fewer than 2 players the countdown is cancelled.
 * The engine has no clock; the caller passes `nowMs`. Returns the state with `startsAt` set, and whether
 * the game should start right now (the caller then runs `startGame`).
 */
export function updateCountdown(
  state: GameState,
  nowMs: number,
  change: 'joined' | 'left',
): { state: GameState; startNow: boolean } {
  if (state.phase !== 'lobby' || !state.options.autoStart) return { state, startNow: false };
  const count = state.players.length;
  const { maxPlayers, startCountdownSeconds } = state.options;

  if (count < MIN_PLAYERS) return { state: { ...state, startsAt: null }, startNow: false };
  if (count >= maxPlayers) return { state, startNow: true };
  if (change === 'joined') {
    if (startCountdownSeconds <= 0) return { state, startNow: true };
    return { state: { ...state, startsAt: nowMs + startCountdownSeconds * 1000 }, startNow: false };
  }
  // Someone left but the room is still viable: keep the existing deadline (or begin one, if none was running).
  return { state: { ...state, startsAt: state.startsAt ?? nowMs + startCountdownSeconds * 1000 }, startNow: false };
}

/** Whether a lobby's countdown has run out. */
export function countdownDue(state: GameState, nowMs: number): boolean {
  return (
    state.phase === 'lobby' &&
    state.options.autoStart &&
    state.startsAt !== null &&
    nowMs >= state.startsAt &&
    state.players.length >= MIN_PLAYERS
  );
}
