import { randomUUID } from 'node:crypto';
import { BOARD, isOwnable } from './data/board.js';
import { BANK_SUPPLY, DEFAULT_OPTIONS, JAIL_FINE, MIN_PLAYERS } from './data/options.js';
import { EngineError } from './errors.js';
import { systemRandom, type RandomSource } from './random.js';
import { canBid, passAuction, placeBid } from './rules/auction.js';
import { declareBankruptcy } from './rules/bankruptcy.js';
import { leaveGame } from './rules/leave.js';
import { build, sellBuilding } from './rules/building.js';
import { freshDecks, shuffleDecks } from './rules/decks.js';
import { amountDue, payDebt } from './rules/debt.js';
import { payJailFine, useJailCard } from './rules/jail.js';
import {
  isManagementAction,
  MANAGEMENT_ACTIONS,
  managementBlockReason,
  managementTargets,
  type ManagementAction,
} from './rules/management.js';
import { mortgageProperty, unmortgageProperty } from './rules/mortgage.js';
import { buyProperty, declineProperty } from './rules/purchase.js';
import {
  acceptTrade,
  cancelTrade,
  isTradeAction,
  proposeTrade,
  rejectTrade,
  tradeActions,
  tradePhaseAllows,
} from './rules/trade.js';
import { rollDice } from './rules/turn.js';
import { advanceTurn } from './rules/turnOrder.js';
import { currentPlayer, debtOf, getPlayer } from './state.js';
import type { Action, ActionResult, ActionType, GameOptions, GameState, Player } from './types.js';

export function createGame(options: Partial<GameOptions> = {}, id: string = randomUUID()): GameState {
  const merged = { ...DEFAULT_OPTIONS, ...options };
  // A sandbox room that does not say how many bots fills every seat but the creator's. Bots exist only in sandbox rooms.
  const bots = merged.sandbox ? (options.bots ?? merged.maxPlayers - 1) : 0;
  return {
    id,
    phase: 'lobby',
    options: { ...merged, bots },
    players: [],
    currentPlayerIndex: 0,
    properties: BOARD.filter(isOwnable).map((s) => ({ spaceIndex: s.index, ownerId: null, mortgaged: false, buildings: 0 })),
    bank: { ...BANK_SUPPLY },
    consecutiveDoubles: 0,
    winnerId: null,
    eliminated: [],
    placements: [],
    lastRoll: null,
    extraRoll: false,
    debts: [],
    freeParkingPot: 0,
    auction: null,
    pendingAuctions: [],
    decks: freshDecks(),
    trades: [],
    nextTradeId: 1,
    startsAt: null,
    eventSeq: 0,
    turnClock: null,
  };
}

/**
 * The opening roll-off: everyone rolls two dice, the highest total goes first, and only the tied
 * players roll again. Returns the winner's seat and every round, for the event.
 */
function rollOff(state: GameState, random: RandomSource): { first: number; rounds: { playerId: string; dice: [number, number] }[][] } {
  const rounds: { playerId: string; dice: [number, number] }[][] = [];
  let contenders = state.players.map((_, i) => i);
  while (contenders.length > 1) {
    const round = contenders.map((i) => ({ i, dice: [random.int(1, 6), random.int(1, 6)] as [number, number] }));
    rounds.push(round.map(({ i, dice }) => ({ playerId: state.players[i]!.id, dice })));
    const best = Math.max(...round.map((r) => r.dice[0] + r.dice[1]));
    contenders = round.filter((r) => r.dice[0] + r.dice[1] === best).map((r) => r.i);
  }
  return { first: contenders[0]!, rounds };
}

/**
 * Begins the game: shuffles the decks and settles who goes first, by a roll-off (the default) or,
 * with `rollOffForFirstTurn` off, the first joiner. Seating order stays the join order; play goes round
 * it from the first player. Rooms call this themselves when their countdown ends; `start_game` calls
 * it for rooms that don't start automatically.
 */
export function startGame(state: GameState, random: RandomSource = systemRandom): ActionResult {
  if (state.phase !== 'lobby') throw new EngineError('INVALID_PHASE', 'The game has already started');
  if (state.players.length < MIN_PLAYERS) throw new EngineError('NOT_ENOUGH_PLAYERS', `A game needs at least ${MIN_PLAYERS} players`);
  const decided = state.options.rollOffForFirstTurn ? rollOff(state, random) : null;
  const first = decided?.first ?? 0;
  return {
    state: shuffleDecks({ ...state, phase: 'awaiting_roll', currentPlayerIndex: first, startsAt: null }, random),
    events: [
      { type: 'game_started' },
      ...(decided ? [{ type: 'turn_order_decided' as const, rounds: decided.rounds, firstPlayerId: state.players[first]!.id }] : []),
    ],
  };
}

/**
 * An organiser's reset: the same players (those who have not left) sit down again at a fresh board with the
 * starting cash, and the game begins again, roll-off included. The game keeps its id and its event numbering,
 * so watchers and event feeds carry on. Not for finished games: their result is already recorded, and a
 * second result for the same game would be dropped.
 */
export function restartGame(state: GameState, random: RandomSource = systemRandom): ActionResult {
  if (state.phase === 'lobby' || state.phase === 'finished') throw new EngineError('INVALID_PHASE', state.phase === 'lobby' ? 'The game has not started yet' : 'A finished game cannot be restarted');
  let fresh: GameState = { ...createGame(state.options, state.id), eventSeq: state.eventSeq };
  for (const p of state.players.filter((x) => !x.left)) fresh = addPlayer(fresh, p.name, p.token, p.id, p.bot).state;
  const started = startGame(fresh, random); // throws NOT_ENOUGH_PLAYERS if too few remain
  return { state: started.state, events: [{ type: 'game_restarted' }, ...started.events] };
}

/** An organiser's end of a game: finished, no winner, no placements, so nobody is scored. */
export function abortGame(state: GameState): ActionResult {
  if (state.phase === 'finished') throw new EngineError('INVALID_PHASE', 'The game is already over');
  return {
    state: { ...state, phase: 'finished', startsAt: null, auction: null, pendingAuctions: [], debts: [], trades: [], turnClock: null, winnerId: null, placements: [] },
    events: [{ type: 'game_aborted' }],
  };
}

/** `id` is the player's registered identity; tests may omit it to get a fresh one. */
export function addPlayer(state: GameState, name: string, token: string, id: string = randomUUID(), bot = false): { state: GameState; player: Player } {
  if (state.phase !== 'lobby') throw new EngineError('INVALID_PHASE', 'Players can only join before the game starts');
  if (state.players.some((p) => p.id === id)) throw new EngineError('ALREADY_IN_GAME', 'You have already joined this game');
  if (state.players.length >= state.options.maxPlayers) throw new EngineError('GAME_FULL', `This room takes at most ${state.options.maxPlayers} players`);
  const player: Player = {
    id,
    name,
    token,
    cash: state.options.startingCash,
    position: 0,
    inJail: false,
    jailTurns: 0,
    getOutOfJailCards: 0,
    buildingCredits: { houses: 0, hotels: 0 },
    bankrupt: false,
    left: false,
    missedTurns: 0,
    bot,
  };
  return { state: { ...state, players: [...state.players, player] }, player };
}

/**
 * The actions only this player can take in the current phase: the turn player's main actions, the
 * current bidder's bid or pass, or a debtor's way out of their debt. Management and trading are
 * added on top for everyone (see availableActions).
 */
function mainActions(state: GameState, player: Player): ActionType[] {
  switch (state.phase) {
    case 'auction':
      if (state.auction?.currentBidderId !== player.id) return [];
      return canBid(state, player.id) ? ['auction_bid', 'auction_pass'] : ['auction_pass'];

    case 'resolving_debt': {
      const debt = debtOf(state, player.id);
      if (!debt) return [];
      return player.cash >= amountDue(state, debt) ? ['pay_debt', 'declare_bankruptcy'] : ['declare_bankruptcy'];
    }

    case 'awaiting_roll': {
      if (currentPlayer(state).id !== player.id) return [];
      const actions: ActionType[] = ['roll_dice'];
      if (player.inJail) {
        if (player.cash >= JAIL_FINE) actions.push('pay_jail_fine');
        if (player.getOutOfJailCards > 0) actions.push('use_jail_card');
      }
      return actions;
    }

    case 'awaiting_buy_decision': {
      if (currentPlayer(state).id !== player.id) return [];
      const space = BOARD[player.position];
      const actions: ActionType[] = ['decline_property'];
      if (space && isOwnable(space) && player.cash >= space.price) actions.unshift('buy_property');
      return actions;
    }

    case 'awaiting_end_turn':
      return currentPlayer(state).id === player.id ? ['end_turn'] : [];

    default:
      return [];
  }
}

/**
 * Actions the given player may legally take right now. As in the official rules, any player may
 * manage property and trade at any time, so those are offered to everyone while the game is in
 * progress, on top of whatever the phase asks of the player whose move it is.
 */
export function availableActions(state: GameState, playerId: string): ActionType[] {
  const player = state.players.find((p) => p.id === playerId);
  if (state.phase === 'lobby') return [...(!state.options.autoStart && state.players.length >= MIN_PLAYERS ? (['start_game'] as const) : []), ...(player ? (['leave_game'] as const) : [])];
  if (state.phase === 'finished') return [];
  if (!player || player.bankrupt) return [];
  const management = MANAGEMENT_ACTIONS.filter((type) => managementTargets(state, playerId, type).length > 0);
  return [...mainActions(state, player), ...management, ...tradeActions(state, playerId), 'leave_game'];
}

/** For each management action the player can take now, the spaces it could be applied to. */
export function actionTargets(state: GameState, playerId: string): Partial<Record<ManagementAction, number[]>> {
  const result: Partial<Record<ManagementAction, number[]>> = {};
  for (const type of MANAGEMENT_ACTIONS) {
    const targets = managementTargets(state, playerId, type);
    if (targets.length > 0) result[type] = targets;
  }
  return result;
}

/** Explains why an action isn't available, as the most useful error. */
function refusal(state: GameState, playerId: string, action: Action): EngineError {
  if (state.phase === 'finished') return new EngineError('INVALID_PHASE', 'The game is over');
  if (state.phase === 'auction') {
    if (state.auction?.currentBidderId !== playerId) return new EngineError('NOT_YOUR_TURN', 'It is not your turn to bid');
    if (action.type === 'auction_bid') return new EngineError('INSUFFICIENT_FUNDS', 'You do not have enough cash to raise the bid');
  } else if (state.phase === 'resolving_debt') {
    if (!debtOf(state, playerId)) return new EngineError('NOT_YOUR_TURN', 'You do not owe a debt');
  } else if (state.phase !== 'lobby' && currentPlayer(state).id !== playerId) {
    return new EngineError('NOT_YOUR_TURN', 'It is not your turn');
  }
  if (action.type === 'buy_property' && state.phase === 'awaiting_buy_decision') {
    return new EngineError('INSUFFICIENT_FUNDS', 'You cannot afford this property');
  }
  const me = getPlayer(state, playerId);
  if (action.type === 'pay_jail_fine' && me.inJail && me.cash < JAIL_FINE) {
    return new EngineError('INSUFFICIENT_FUNDS', `The fine is $${JAIL_FINE}`);
  }
  return new EngineError('INVALID_PHASE', `Action ${action.type} is not allowed in phase ${state.phase}`);
}

/** Core transition: (state, action) -> new state + events. Never mutates input. */
export function applyAction(
  state: GameState,
  playerId: string,
  action: Action,
  random: RandomSource = systemRandom,
): ActionResult {
  if (!state.players.some((p) => p.id === playerId)) {
    throw new EngineError('PLAYER_NOT_FOUND', 'Unknown player');
  }
  // Management and trade actions are gated only by the game state, not by whose turn it is, so that
  // an illegal target gets a precise error (for example MUST_BUILD_EVENLY) rather than "not allowed".
  if (isManagementAction(action.type)) {
    const blocked = managementBlockReason(state, playerId, action.type);
    if (blocked) throw new EngineError('INVALID_PHASE', blocked);
  } else if (isTradeAction(action.type)) {
    if (!tradePhaseAllows(state)) throw new EngineError('INVALID_PHASE', 'The game is not in progress');
  } else if (!availableActions(state, playerId).includes(action.type)) {
    throw refusal(state, playerId, action);
  }

  switch (action.type) {
    case 'start_game':
      return startGame(state, random);
    case 'roll_dice':
      return rollDice(state, playerId, random);
    case 'buy_property':
      return buyProperty(state);
    case 'decline_property':
      return declineProperty(state);
    case 'auction_bid':
      return placeBid(state, playerId, action.amount);
    case 'auction_pass':
      return passAuction(state, playerId);
    case 'mortgage_property':
      return mortgageProperty(state, playerId, action.spaceIndex);
    case 'unmortgage_property':
      return unmortgageProperty(state, playerId, action.spaceIndex);
    case 'build':
      return build(state, playerId, action.spaceIndex);
    case 'sell_building':
      return sellBuilding(state, playerId, action.spaceIndex);
    case 'propose_trade':
      return proposeTrade(state, playerId, action.toPlayerId, action.give, action.receive, action.unmortgage);
    case 'accept_trade':
      return acceptTrade(state, playerId, action.tradeId, action.unmortgage);
    case 'reject_trade':
      return rejectTrade(state, playerId, action.tradeId);
    case 'cancel_trade':
      return cancelTrade(state, playerId, action.tradeId);
    case 'pay_jail_fine':
      return payJailFine(state, playerId);
    case 'use_jail_card':
      return useJailCard(state, playerId);
    case 'pay_debt':
      return payDebt(state, playerId, random, action.unmortgage);
    case 'declare_bankruptcy':
      return declareBankruptcy(state, playerId);
    case 'leave_game':
      return leaveGame(state, playerId);
    case 'end_turn':
      return { state: advanceTurn(state), events: [{ type: 'turn_ended', playerId }] };
  }
}
