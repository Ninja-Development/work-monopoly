import { BOARD, isOwnable } from '../data/board.js';
import { EngineError } from '../errors.js';
import { charge, getPlayer, updatePlayer, updateProperty } from '../state.js';
import type { ActionResult, Auction, GameEvent, GamePhase, GameState, Money, PlayerId } from '../types.js';
import { nextPhase } from './phase.js';
import { advanceTurn } from './turnOrder.js';

/**
 * Starts an auction for an unowned property. Everyone still in the game may bid,
 * including the player who declined. Bidding begins with the player after the
 * current one and goes around the table, one decision per turn.
 */
export function startAuction(state: GameState, spaceIndex: number, resumePhase: GamePhase | null = null): ActionResult {
  const space = BOARD[spaceIndex];
  if (!space || !isOwnable(space)) throw new EngineError('INVALID_PHASE', 'That space cannot be auctioned');
  const n = state.players.length;
  const bidderOrder: PlayerId[] = [];
  for (let i = 1; i <= n; i++) {
    const p = state.players[(state.currentPlayerIndex + i) % n]!;
    if (!p.bankrupt) bidderOrder.push(p.id);
  }
  const first = bidderOrder[0]!;
  const auction: Auction = {
    kind: 'property',
    spaceIndex,
    resumePhase,
    bidderOrder,
    passed: [],
    currentBidderId: first,
    turnEndsAt: null,
    highBid: 0,
    highBidderId: null,
  };
  return {
    state: { ...state, phase: 'auction', auction },
    events: [{ type: 'auction_started', spaceIndex, firstBidderId: first }],
  };
}

/**
 * Starts an auction for one scarce house or hotel. Used when the bank has fewer buildings than there
 * are players who want to build: those players bid, starting with the one after the requester.
 * The winner pays their bid (instead of the building's cost) and receives a building credit to
 * place with the normal `build` action. Play returns to the phase it was in.
 */
export function startBuildingAuction(
  state: GameState,
  kind: 'house' | 'hotel',
  requesterId: PlayerId,
  participants: PlayerId[],
): ActionResult {
  const n = state.players.length;
  const start = state.players.findIndex((p) => p.id === requesterId);
  const bidderOrder: PlayerId[] = [];
  for (let i = 1; i <= n; i++) {
    const p = state.players[(start + i) % n]!;
    if (!p.bankrupt && participants.includes(p.id)) bidderOrder.push(p.id);
  }
  const first = bidderOrder[0]!;
  const auction: Auction = {
    kind,
    spaceIndex: null,
    resumePhase: state.phase,
    bidderOrder,
    passed: [],
    currentBidderId: first,
    turnEndsAt: null,
    highBid: 0,
    highBidderId: null,
  };
  return {
    state: { ...state, phase: 'auction', auction },
    events: [{ type: 'building_auction_started', kind, firstBidderId: first, bidders: bidderOrder }],
  };
}

/** Whether the current bidder has run out of time (the engine has no clock, so the caller supplies it). */
export function auctionTurnDue(state: GameState, nowMs: number): boolean {
  const a = state.auction;
  return state.phase === 'auction' && !!a && a.turnEndsAt !== null && nowMs >= a.turnEndsAt;
}

function requireAuction(state: GameState, playerId: PlayerId): Auction {
  const a = state.auction;
  if (state.phase !== 'auction' || !a) throw new EngineError('INVALID_PHASE', 'No auction in progress');
  if (a.currentBidderId !== playerId) throw new EngineError('NOT_YOUR_TURN', 'It is not your turn to bid');
  return a;
}

/** Whether the player can raise the bid: they need cash for at least highBid + 1. */
export function canBid(state: GameState, playerId: PlayerId): boolean {
  const a = state.auction;
  return !!a && getPlayer(state, playerId).cash > a.highBid;
}

export function placeBid(state: GameState, playerId: PlayerId, amount: Money): ActionResult {
  const a = requireAuction(state, playerId);
  if (!Number.isInteger(amount) || amount <= a.highBid) {
    throw new EngineError('INVALID_BID', `Bid must be a whole number above the current bid of $${a.highBid}`);
  }
  if (amount > getPlayer(state, playerId).cash) {
    throw new EngineError('INSUFFICIENT_FUNDS', 'You cannot bid more cash than you have');
  }
  const updated: Auction = { ...a, highBid: amount, highBidderId: playerId };
  const events: GameEvent[] = [{ type: 'auction_bid', playerId, amount }];
  return advance({ ...state, auction: updated }, playerId, events);
}

/** Passing drops the player out of this auction for good. */
export function passAuction(state: GameState, playerId: PlayerId): ActionResult {
  const a = requireAuction(state, playerId);
  const updated: Auction = { ...a, passed: [...a.passed, playerId] };
  return advance({ ...state, auction: updated }, playerId, [{ type: 'auction_passed', playerId }]);
}

/**
 * A bidder leaves the game mid-auction. They drop out for good. If they held the high bid it no
 * longer stands: bidding reopens from zero and everyone who had passed may bid again, because they
 * passed at a price that no longer exists. If it was their turn to bid, the next bidder is up; if that
 * leaves nobody to bid, the auction settles.
 */
export function removeBidder(state: GameState, playerId: PlayerId): ActionResult {
  const a = state.auction!;
  if (!a.bidderOrder.includes(playerId)) return { state, events: [] };
  const events: GameEvent[] = [];
  let { passed, highBid, highBidderId } = a;
  if (highBidderId === playerId) {
    events.push({ type: 'auction_bid_withdrawn', playerId, amount: highBid });
    highBid = 0;
    highBidderId = null;
    passed = [];
  }
  // They stay in bidderOrder (so the turn order can step past them) but are marked as having passed.
  const updated: GameState = { ...state, auction: { ...a, passed: [...passed, playerId], highBid, highBidderId } };
  if (a.currentBidderId === playerId) return advance(updated, playerId, events);
  const waiting = a.bidderOrder.filter((id) => ![...passed, playerId].includes(id) && id !== highBidderId);
  return waiting.length === 0 ? settle(updated, events) : { state: updated, events };
}

/** Moves to the next bidder who still needs to act, or settles the auction. */
function advance(state: GameState, actorId: PlayerId, events: GameEvent[]): ActionResult {
  const a = state.auction!;
  // The high bidder needs no further turn: they win unless someone outbids them.
  const waiting = a.bidderOrder.filter((id) => !a.passed.includes(id) && id !== a.highBidderId);
  if (waiting.length === 0) return settle(state, events);

  const start = a.bidderOrder.indexOf(actorId);
  for (let i = 1; i <= a.bidderOrder.length; i++) {
    const id = a.bidderOrder[(start + i) % a.bidderOrder.length]!;
    if (waiting.includes(id)) {
      // A new bidder's turn starts: the service stamps their deadline.
      return { state: { ...state, auction: { ...a, currentBidderId: id, turnEndsAt: null } }, events };
    }
  }
  return settle(state, events);
}

function settle(state: GameState, events: GameEvent[]): ActionResult {
  const a = state.auction!;
  const base: GameState = { ...state, auction: null };
  if (a.kind !== 'property') return settleBuilding(base, a, a.kind, events);

  const spaceIndex = a.spaceIndex!;
  if (!a.highBidderId) {
    return afterAuction(base, [...events, { type: 'auction_unsold', spaceIndex }], a.resumePhase);
  }
  // A bid never exceeds the bidder's cash, and the high bidder's cash is protected from being
  // spent elsewhere while the auction runs (see spendableCash), so this always pays.
  const paid = charge(base, a.highBidderId, null, a.highBid, `auction for space ${spaceIndex}`);
  const owned = updateProperty(paid.state, spaceIndex, { ownerId: a.highBidderId });
  return afterAuction(
    owned,
    [...events, { type: 'auction_won', playerId: a.highBidderId, spaceIndex, amount: a.highBid }],
    a.resumePhase,
  );
}

function settleBuilding(base: GameState, a: Auction, kind: 'house' | 'hotel', events: GameEvent[]): ActionResult {
  if (!a.highBidderId) {
    return afterAuction(base, [...events, { type: 'building_auction_unsold', kind }], a.resumePhase);
  }
  const winnerId = a.highBidderId;
  const paid = charge(base, winnerId, null, a.highBid, `auction for a ${kind}`);
  const key = kind === 'house' ? 'houses' : 'hotels';
  const next = updatePlayer(
    { ...paid.state, bank: { ...paid.state.bank, [key]: paid.state.bank[key] - 1 } },
    winnerId,
    (p) => ({ ...p, buildingCredits: { ...p.buildingCredits, [key]: p.buildingCredits[key] + 1 } }),
  );
  return afterAuction(next, [...events, { type: 'building_auction_won', playerId: winnerId, kind, amount: a.highBid }], a.resumePhase);
}

/**
 * What follows any auction, property or building: the next queued auction (properties surrendered by
 * a bankrupt or departed player), the next player's turn (if the player whose turn it was is out), or
 * the normal turn flow.
 */
function afterAuction(state: GameState, events: GameEvent[], resume: GamePhase | null = null): ActionResult {
  const [next, ...rest] = state.pendingAuctions;
  if (next !== undefined) {
    const started = startAuction({ ...state, pendingAuctions: rest }, next, resume);
    return { state: started.state, events: [...events, ...started.events] };
  }
  if (state.debts.length > 0) return { state: { ...state, phase: 'resolving_debt' }, events };
  if (state.players[state.currentPlayerIndex]?.bankrupt) return { state: advanceTurn(state), events };
  // A building auction can start during a debt, and the debtor may have left while it ran.
  const back = resume === 'resolving_debt' ? null : resume;
  return { state: { ...state, phase: back ?? nextPhase(state) }, events };
}
