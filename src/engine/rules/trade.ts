import { BOARD, isOwnable, spacesInGroup } from '../data/board.js';
import { MAX_OPEN_TRADES } from '../data/options.js';
import { EngineError } from '../errors.js';
import { getPlayer, getProperty, updatePlayer, updateProperty } from '../state.js';
import type { ActionResult, ActionType, GameEvent, GameState, Money, PlayerId, Trade, TradeAssets } from '../types.js';
import { mortgageInterest, unmortgageCost } from './mortgage.js';

export const TRADE_ACTIONS = ['propose_trade', 'accept_trade', 'reject_trade', 'cancel_trade'] as const;

export function isTradeAction(type: ActionType): boolean {
  return (TRADE_ACTIONS as readonly string[]).includes(type);
}

/** As in the official rules, players may trade at any time while the game is in progress. */
export function tradePhaseAllows(state: GameState): boolean {
  return state.phase !== 'lobby' && state.phase !== 'finished';
}

export const emptyAssets = (): TradeAssets => ({ cash: 0, properties: [], jailCards: [] });

const atOfferLimit = (state: GameState, playerId: PlayerId) => state.trades.filter((t) => t.fromId === playerId).length >= MAX_OPEN_TRADES;

/** Trade actions this player could take right now (any player, not just the one whose turn it is). */
export function tradeActions(state: GameState, playerId: PlayerId): ActionType[] {
  if (!tradePhaseAllows(state)) return [];
  const me = state.players.find((p) => p.id === playerId);
  if (!me || me.bankrupt) return [];
  const actions: ActionType[] = [];
  if (!atOfferLimit(state, playerId) && state.players.some((p) => p.id !== playerId && !p.bankrupt)) actions.push('propose_trade');
  if (state.trades.some((t) => t.toId === playerId)) actions.push('accept_trade', 'reject_trade');
  if (state.trades.some((t) => t.fromId === playerId)) actions.push('cancel_trade');
  return actions;
}

function fail(message: string): never {
  throw new EngineError('INVALID_TRADE', message);
}

/** Checks that `ownerId` really owns everything on their side of the trade and may part with it. */
function checkSide(state: GameState, ownerId: PlayerId, assets: TradeAssets, who: string) {
  const owner = getPlayer(state, ownerId);
  if (!Number.isInteger(assets.cash) || assets.cash < 0) fail(`${who} cash must be a whole number, zero or more`);
  if (assets.cash > owner.cash) fail(`${who} only has $${owner.cash}`);

  if (new Set(assets.properties).size !== assets.properties.length) fail(`${who} lists a property twice`);
  for (const index of assets.properties) {
    const space = BOARD[index];
    const prop = getProperty(state, index);
    if (!space || !isOwnable(space) || !prop) fail(`Space ${index} is not a property`);
    if (prop.ownerId !== ownerId) fail(`${who} does not own ${space.name}`);
    if (space.kind === 'street') {
      const built = spacesInGroup(space.group).some((s) => (getProperty(state, s.index)?.buildings ?? 0) > 0);
      if (built) fail(`${space.name} cannot be traded while its colour group has buildings`);
    }
  }

  if (new Set(assets.jailCards).size !== assets.jailCards.length) fail(`${who} lists a Get Out of Jail Free card twice`);
  for (const deck of assets.jailCards) {
    if (state.decks[deck].jailCardHolder !== ownerId) fail(`${who} does not hold the ${deck.replace('_', ' ')} Get Out of Jail Free card`);
  }
}

/** The mortgaged properties among `incoming` that the receiver chose to lift on the spot. */
function checkLifts(state: GameState, incoming: TradeAssets, lifts: number[], who: string) {
  if (new Set(lifts).size !== lifts.length) fail(`${who} lists a property twice to unmortgage`);
  for (const index of lifts) {
    if (!incoming.properties.includes(index) || !getProperty(state, index)?.mortgaged) {
      fail(`${who} can only unmortgage mortgaged properties they are receiving`);
    }
  }
}

/**
 * What the receiver pays the bank for mortgaged properties they are getting: 10% interest on each,
 * or, for those they lift on the spot, the mortgage value plus 10%.
 */
function incomingCost(state: GameState, incoming: TradeAssets, lifts: number[]): Money {
  return incoming.properties.reduce((sum, index) => {
    const space = BOARD[index];
    if (!space || !isOwnable(space) || !getProperty(state, index)?.mortgaged) return sum;
    return sum + (lifts.includes(index) ? unmortgageCost(space) : mortgageInterest(space));
  }, 0);
}

/**
 * Throws INVALID_TRADE unless the trade could be carried out right now.
 * `acceptorLifts` are the properties the recipient will unmortgage on acceptance.
 */
export function validateTrade(state: GameState, trade: Trade, acceptorLifts: number[] = []): void {
  const from = state.players.find((p) => p.id === trade.fromId);
  const to = state.players.find((p) => p.id === trade.toId);
  if (!from || !to) fail('Unknown player');
  if (from.bankrupt || to.bankrupt) fail('Both players must still be in the game');
  if (from.id === to.id) fail('You cannot trade with yourself');

  const empty = (a: TradeAssets) => a.cash === 0 && a.properties.length === 0 && a.jailCards.length === 0;
  if (empty(trade.give) && empty(trade.receive)) fail('A trade must include something');

  checkSide(state, from.id, trade.give, from.name);
  checkSide(state, to.id, trade.receive, to.name);
  checkLifts(state, trade.receive, trade.unmortgage, from.name);
  checkLifts(state, trade.give, acceptorLifts, to.name);

  // Each side pays the bank for mortgaged properties received, straight away. Cash backing the
  // winning bid in a running auction can't be given up.
  const committed = (id: PlayerId) => {
    const a = state.phase === 'auction' ? state.auction : null;
    return a && a.highBidderId === id ? a.highBid : 0;
  };
  const fromAfter = from.cash - trade.give.cash + trade.receive.cash - incomingCost(state, trade.receive, trade.unmortgage);
  const toAfter = to.cash - trade.receive.cash + trade.give.cash - incomingCost(state, trade.give, acceptorLifts);
  for (const [player, after] of [[from, fromAfter], [to, toAfter]] as const) {
    if (after < 0) fail(`${player.name} cannot afford the mortgage interest or unmortgage cost`);
    if (after < committed(player.id)) fail(`${player.name}'s cash is tied up in a winning bid`);
  }
}

export function proposeTrade(
  state: GameState,
  fromId: PlayerId,
  toId: PlayerId,
  give: TradeAssets,
  receive: TradeAssets,
  unmortgage: number[] = [],
): ActionResult {
  const trade: Trade = { id: `trade-${state.nextTradeId}`, fromId, toId, give, receive, unmortgage, expiresAt: null };
  validateTrade(state, trade);
  // Without a cap one player could bloat the game state, and every response, without limit.
  if (atOfferLimit(state, fromId)) fail(`You already have ${MAX_OPEN_TRADES} offers waiting for an answer: withdraw one first`);
  return {
    state: { ...state, trades: [...state.trades, trade], nextTradeId: state.nextTradeId + 1 },
    events: [{ type: 'trade_proposed', trade }],
  };
}

function findTrade(state: GameState, tradeId: string): Trade {
  const trade = state.trades.find((t) => t.id === tradeId);
  if (!trade) throw new EngineError('TRADE_NOT_FOUND', `No pending trade ${tradeId}`);
  return trade;
}

const without = (state: GameState, tradeId: string): GameState => ({
  ...state,
  trades: state.trades.filter((t) => t.id !== tradeId),
});

export function rejectTrade(state: GameState, playerId: PlayerId, tradeId: string): ActionResult {
  const trade = findTrade(state, tradeId);
  if (trade.toId !== playerId) fail('Only the player the trade was offered to can reject it');
  return { state: without(state, tradeId), events: [{ type: 'trade_rejected', tradeId, byPlayerId: playerId }] };
}

export function cancelTrade(state: GameState, playerId: PlayerId, tradeId: string): ActionResult {
  const trade = findTrade(state, tradeId);
  if (trade.fromId !== playerId) fail('Only the player who proposed the trade can withdraw it');
  return { state: without(state, tradeId), events: [{ type: 'trade_cancelled', tradeId, reason: 'withdrawn' }] };
}

export function acceptTrade(state: GameState, playerId: PlayerId, tradeId: string, unmortgage: number[] = []): ActionResult {
  const trade = findTrade(state, tradeId);
  if (trade.toId !== playerId) fail('Only the player the trade was offered to can accept it');
  // Things may have changed since the proposal (cash spent, a house built, a property sold...).
  validateTrade(state, trade, unmortgage);

  let next = without(state, tradeId);
  next = transfer(next, trade.fromId, trade.toId, trade.give);
  next = transfer(next, trade.toId, trade.fromId, trade.receive);
  const events: GameEvent[] = [{ type: 'trade_accepted', trade }];

  // Whoever received mortgaged properties pays the bank: interest, or the full cost of lifting them.
  const receipts = [
    { receiverId: trade.toId, incoming: trade.give, lifts: unmortgage },
    { receiverId: trade.fromId, incoming: trade.receive, lifts: trade.unmortgage },
  ];
  for (const { receiverId, incoming, lifts } of receipts) {
    const cost = incomingCost(state, incoming, lifts);
    if (cost === 0) continue;
    next = updatePlayer(next, receiverId, (p) => ({ ...p, cash: p.cash - cost }));
    for (const index of lifts) {
      next = updateProperty(next, index, { mortgaged: false });
      const space = BOARD[index]!;
      if (isOwnable(space)) events.push({ type: 'property_unmortgaged', playerId: receiverId, spaceIndex: index, cost: unmortgageCost(space) });
    }
    events.push({ type: 'cash_paid', playerId: receiverId, amount: cost, toIds: [], reason: 'mortgage costs on traded property' });
  }

  const pruned = pruneInvalidTrades(next);
  return { state: pruned.state, events: [...events, ...pruned.events] };
}

/** Hands one side's assets from `fromId` to `toId`. Validation has already passed. */
function transfer(state: GameState, fromId: PlayerId, toId: PlayerId, assets: TradeAssets): GameState {
  let next = updatePlayer(state, fromId, (p) => ({
    ...p,
    cash: p.cash - assets.cash,
    getOutOfJailCards: p.getOutOfJailCards - assets.jailCards.length,
  }));
  next = updatePlayer(next, toId, (p) => ({
    ...p,
    cash: p.cash + assets.cash,
    getOutOfJailCards: p.getOutOfJailCards + assets.jailCards.length,
  }));
  for (const index of assets.properties) next = updateProperty(next, index, { ownerId: toId });
  const decks = { ...next.decks };
  for (const deck of assets.jailCards) decks[deck] = { ...decks[deck], jailCardHolder: toId };
  return { ...next, decks };
}

/** Whether any pending proposal has lapsed. The engine has no clock: the service passes the time. */
export function tradesDue(state: GameState, nowMs: number): boolean {
  return state.trades.some((t) => t.expiresAt != null && nowMs >= t.expiresAt);
}

/** Withdraws the proposals that have lapsed. A trade that was already answered is gone, so this can never undo one. */
export function expireTrades(state: GameState, nowMs: number): { state: GameState; events: GameEvent[] } {
  const lapsed = state.trades.filter((t) => t.expiresAt != null && nowMs >= t.expiresAt);
  if (lapsed.length === 0) return { state, events: [] };
  return {
    state: { ...state, trades: state.trades.filter((t) => !lapsed.includes(t)) },
    events: lapsed.map((t): GameEvent => ({ type: 'trade_cancelled', tradeId: t.id, reason: 'expired' })),
  };
}

/** Drops pending trades that can no longer be carried out, e.g. after a bankruptcy or another trade. */
export function pruneInvalidTrades(state: GameState): { state: GameState; events: GameEvent[] } {
  const events: GameEvent[] = [];
  const trades = state.trades.filter((trade) => {
    try {
      validateTrade(state, trade);
      return true;
    } catch {
      events.push({ type: 'trade_cancelled', tradeId: trade.id, reason: 'no_longer_valid' });
      return false;
    }
  });
  return { state: { ...state, trades }, events };
}
