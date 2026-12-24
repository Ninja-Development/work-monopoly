import type { Action, ActionType, GameState, GamePhase, PlayerId } from '../types.js';
import { currentPlayer, updatePlayer } from '../state.js';
import type { ActionResult } from '../types.js';
import { leaveGame } from './leave.js';

/**
 * Time limits for the phases that wait on one player. The engine has no clock of its own: the
 * service stamps `turnClock.endsAt` and asks `turnClockDue`, as it does for auctions and room starts.
 * Official Monopoly has no clock; this is a house rule so an idle player cannot stall a game.
 */

/** Who the game is waiting on right now, or null if no clock applies (lobby, auction, finished). */
export function waitingOn(state: GameState): { playerId: PlayerId; phase: GamePhase } | null {
  switch (state.phase) {
    case 'awaiting_roll':
    case 'awaiting_buy_decision':
    case 'awaiting_end_turn':
      return { playerId: currentPlayer(state).id, phase: state.phase };
    case 'resolving_debt': {
      // Several players can owe at once. Taking them one at a time keeps it fair: each gets a full
      // window, and a timeout only ever ends one player's game.
      const debtor = state.debts[0]?.debtorId;
      return debtor ? { playerId: debtor, phase: state.phase } : null;
    }
    default:
      return null;
  }
}

/** The limit in seconds for the phase (0 or less = none). Games saved before these options existed have none. */
export function clockSeconds(state: GameState, phase: GamePhase): number {
  const seconds = phase === 'resolving_debt' ? state.options.debtSeconds : state.options.turnSeconds;
  return seconds > 0 ? seconds : 0;
}

export function turnClockDue(state: GameState, nowMs: number): boolean {
  const clock = state.turnClock;
  return !!clock && nowMs >= clock.endsAt;
}

/**
 * What the engine does for a player who ran out of time: the least harmful move that keeps the game
 * going. It never spends the player's money: a purchase is declined (so it goes to auction), and a
 * debt that was not settled in time is bankruptcy.
 */
export function timeoutAction(phase: GamePhase): Action | null {
  switch (phase) {
    case 'awaiting_roll':
      return { type: 'roll_dice' };
    case 'awaiting_buy_decision':
      return { type: 'decline_property' };
    case 'awaiting_end_turn':
      return { type: 'end_turn' };
    case 'resolving_debt':
      return { type: 'declare_bankruptcy' };
    default:
      return null;
  }
}

/**
 * Whether this action by the player being waited on earns them a fresh clock when the phase and
 * player stay the same (a roll that came up doubles, paying the jail fine). Only real progress
 * counts: mortgaging and unmortgaging in a loop must not be a way to stall. In debt, raising money
 * is progress, and it is finite.
 */
export function resetsClock(phase: GamePhase, type: ActionType): boolean {
  if (phase === 'resolving_debt') return type === 'pay_debt' || type === 'mortgage_property' || type === 'sell_building';
  return type === 'roll_dice' || type === 'buy_property' || type === 'decline_property' || type === 'end_turn' || type === 'pay_jail_fine' || type === 'use_jail_card';
}

/** Actions that show a player is there (as opposed to trades and property management, which a script could spam). */
export function showsLife(type: ActionType): boolean {
  return ['roll_dice', 'buy_property', 'decline_property', 'end_turn', 'pay_jail_fine', 'use_jail_card', 'pay_debt', 'declare_bankruptcy', 'auction_bid', 'auction_pass'].includes(type);
}

/** The player acted for themselves, so their run of missed turns is over. */
export function clearMissedTurns(state: GameState, playerId: PlayerId): GameState {
  const p = state.players.find((x) => x.id === playerId);
  return p && p.missedTurns > 0 ? updatePlayer(state, playerId, (x) => ({ ...x, missedTurns: 0 })) : state;
}

/**
 * Counts a timeout against the player, given the result of the move the engine made for them. At the
 * limit they are removed exactly as if they had left: their assets go to the bank (or to the player
 * they owe) and the properties are auctioned, so an absent player cannot hold the table up for good.
 */
export function recordTimeout(result: ActionResult, playerId: PlayerId): ActionResult {
  const { state } = result;
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.bankrupt || player.left || state.phase === 'finished') return result;
  const missed = (player.missedTurns ?? 0) + 1;
  const counted = updatePlayer(state, playerId, (p) => ({ ...p, missedTurns: missed }));
  const limit = state.options.forfeitAfterTimeouts;
  if (!(limit > 0) || missed < limit) return { state: counted, events: result.events };
  const left = leaveGame(counted, playerId);
  return { state: left.state, events: [...result.events, { type: 'player_forfeited_for_inactivity', playerId, timeouts: missed }, ...left.events] };
}
