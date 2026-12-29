import { GROUPS, PROPERTIES, type Group } from './board.js';
import { RESERVE } from './bidding.js';
import type { GameState, Trade, TradeAssets } from './types.js';

/**
 * Trading is what lets games end. Greedy buying leaves properties split between players, so nobody owns a
 * whole colour group, nobody can build, and rents stay too small to bankrupt anyone. The bot buys properties
 * from other players to finish its sets, and sells one when the price is right.
 *
 * Everything here rests on one idea: what a seller will take for a property (askingPrice) is what a buyer
 * who would complete a set can afford to pay (WORTH_TO_BUYER), so such deals happen.
 */

// Prices are whole dollars and these multiples are whole percentages, so the arithmetic stays in integers
// (90 * 1.1 is 99.00000000000001 in floating point, which would round up to $100).

/** What a seller wants for a property, as a percentage of its list price. */
export const ASK = {
  /** An ordinary sale. */
  plain: 100,
  /** The buyer would own the whole colour group: the seller is handing over what makes building possible. */
  buyerCompletes: 150,
  /** The seller owns other spaces in the group, so selling weakens a set it is working on. */
  sellerHasStake: 200,
} as const;

/** The most the bot will pay for a property, as a percentage of its list price. */
export const WORTH_TO_BUYER = {
  /** It would own the whole colour group. */
  completes: 250,
  /** It already owns part of the group. */
  grows: 160,
  /** It owns nothing else in the group. */
  plain: 75,
} as const;

/** The bot offers this percentage of the seller's asking price, so a sensible seller says yes. */
export const OFFER_PERCENT = 110;

/** `percent` of `amount`, rounded up to a whole dollar. */
const percentOf = (amount: number, percent: number) => Math.ceil((amount * percent) / 100);

/** What one side hands over: the shape the API takes for each side of a trade. */
export type Assets = TradeAssets;

/** A trade the bot is proposing. */
export interface TradeOffer {
  toPlayerId: string;
  give: Assets;
  receive: Assets;
}

/** Cash `id` has offered in trades that are still open. It is spoken for, so spending it would make those offers fail. */
export const promisedCash = (state: GameState, id: string) => state.trades.filter((t) => t.fromId === id).reduce((sum, t) => sum + t.give.cash, 0);

const nothing = (): Assets => ({ cash: 0, properties: [], jailCards: [] });

const prop = (state: GameState, space: number) => state.properties.find((p) => p.spaceIndex === space);
const ownerOf = (state: GameState, space: number) => prop(state, space)?.ownerId ?? null;
const cashOf = (state: GameState, id: string) => state.players.find((p) => p.id === id)?.cash ?? 0;
const isActive = (state: GameState, id: string) => state.players.some((p) => p.id === id && !p.bankrupt && !p.left);

/** No building anywhere in the group, as the engine requires before any of it can be traded. */
const groupIsBare = (state: GameState, group: Group) => GROUPS[group].every((i) => (prop(state, i)?.buildings ?? 0) === 0);
const anyMortgaged = (state: GameState, spaces: number[]) => spaces.some((i) => prop(state, i)?.mortgaged);

/** What `seller` wants for `space` if it goes to `buyer`. Infinity means it is not for sale: it finishes the seller's own set. */
export function askingPrice(state: GameState, seller: string, space: number, buyer: string): number {
  const info = PROPERTIES[space];
  if (!info) return Infinity;
  const others = GROUPS[info.group].filter((i) => i !== space);
  const sellerHolds = others.filter((i) => ownerOf(state, i) === seller).length;
  if (sellerHolds === others.length) return Infinity;
  const buyerCompletes = others.every((i) => ownerOf(state, i) === buyer);
  const multiple = sellerHolds > 0 ? ASK.sellerHasStake : buyerCompletes ? ASK.buyerCompletes : ASK.plain;
  return percentOf(info.price, multiple);
}

/** What `space` is worth to `buyer`, judged by how it fits with what they already own. */
export function worthToBuyer(state: GameState, buyer: string, space: number): number {
  const info = PROPERTIES[space];
  if (!info) return 0;
  const others = GROUPS[info.group].filter((i) => i !== space);
  const held = others.filter((i) => ownerOf(state, i) === buyer).length;
  const multiple = held === others.length ? WORTH_TO_BUYER.completes : held > 0 ? WORTH_TO_BUYER.grows : WORTH_TO_BUYER.plain;
  return percentOf(info.price, multiple);
}

/**
 * Whether the trade could be carried out as it stands. The engine checks this again when it is accepted, and
 * refuses a trade that no longer holds, so the bot checks first rather than ask for something that will be refused.
 * It also turns away anything the bot does not know how to value: jail cards and mortgaged properties.
 */
function isPlain(state: GameState, trade: Pick<Trade, 'fromId' | 'toId' | 'give' | 'receive'>): boolean {
  if (trade.give.jailCards.length > 0 || trade.receive.jailCards.length > 0) return false;
  if (!isActive(state, trade.fromId) || !isActive(state, trade.toId)) return false;
  if (cashOf(state, trade.fromId) < trade.give.cash || cashOf(state, trade.toId) < trade.receive.cash) return false;
  const sides: [string, number[]][] = [[trade.fromId, trade.give.properties], [trade.toId, trade.receive.properties]];
  for (const [owner, spaces] of sides) {
    for (const space of spaces) {
      const info = PROPERTIES[space];
      if (!info || ownerOf(state, space) !== owner) return false;
      if (info.group !== 'railroad' && info.group !== 'utility' && !groupIsBare(state, info.group)) return false;
    }
    if (anyMortgaged(state, spaces)) return false;
  }
  return trade.give.cash > 0 || trade.receive.cash > 0 || trade.give.properties.length > 0 || trade.receive.properties.length > 0;
}

/**
 * Whether to accept a trade offered to `me`. Accept only if it comes out ahead on the bot's own prices and
 * leaves it with its cash reserve; otherwise reject, which also clears the offer away.
 */
export function answerTrade(state: GameState, me: string, trade: Trade): 'accept' | 'reject' {
  if (trade.toId !== me || !isPlain(state, trade)) return 'reject';
  const cashAfter = cashOf(state, me) + trade.give.cash - trade.receive.cash - promisedCash(state, me);
  if (cashAfter < RESERVE) return 'reject';

  const gets = trade.give.cash + trade.give.properties.reduce((sum, s) => sum + worthToBuyer(state, me, s), 0);
  const gives = trade.receive.cash + trade.receive.properties.reduce((sum, s) => sum + askingPrice(state, me, s, trade.fromId), 0);
  return Number.isFinite(gives) && gets > gives ? 'accept' : 'reject';
}

/**
 * The colour groups that an open trade, anyone's, already involves. The bot leaves them alone until that trade is settled.
 * Without this, two bots that each hold one street of a group both propose to buy the other's at the same time, both
 * accept, and they have swapped streets and are back where they started: for ever.
 */
function groupsInOpenTrades(state: GameState): Set<Group> {
  const groups = new Set<Group>();
  for (const t of state.trades) {
    for (const space of [...t.give.properties, ...t.receive.properties]) {
      const info = PROPERTIES[space];
      if (info) groups.add(info.group);
    }
  }
  return groups;
}

/**
 * A trade that moves the bot closer to a full colour group, or null. It picks a street group where the bot
 * holds part but not all, and asks the owner of one missing space for it, paying cash a little over that
 * owner's asking price. Finishing a group comes first; otherwise it takes the group it is furthest along in.
 * Railroads and utilities are left out: owning them all never lets anyone build, so they cannot end a game.
 */
export function findOffer(state: GameState, me: string): TradeOffer | null {
  const cash = cashOf(state, me) - promisedCash(state, me);
  const busy = groupsInOpenTrades(state);
  const options: { space: number; owner: string; offer: number; completes: boolean; progress: number }[] = [];

  for (const [group, members] of Object.entries(GROUPS) as [Group, readonly number[]][]) {
    if (group === 'railroad' || group === 'utility' || !groupIsBare(state, group) || busy.has(group)) continue;
    const mine = members.filter((i) => ownerOf(state, i) === me).length;
    if (mine === 0 || mine === members.length) continue;
    const completes = mine === members.length - 1;
    for (const space of members) {
      const owner = ownerOf(state, space);
      if (!owner || owner === me || !isActive(state, owner) || prop(state, space)?.mortgaged) continue;
      const ask = askingPrice(state, owner, space, me);
      const price = PROPERTIES[space]?.price ?? 0;
      const offer = percentOf(ask, OFFER_PERCENT);
      const limit = percentOf(price, completes ? WORTH_TO_BUYER.completes : WORTH_TO_BUYER.grows);
      if (!Number.isFinite(ask) || offer > limit || cash - offer < RESERVE) continue;
      options.push({ space, owner, offer, completes, progress: mine / members.length });
    }
  }

  options.sort((a, b) => Number(b.completes) - Number(a.completes) || b.progress - a.progress || a.offer - b.offer);
  const best = options[0];
  if (!best) return null;
  return { toPlayerId: best.owner, give: { ...nothing(), cash: best.offer }, receive: { ...nothing(), properties: [best.space] } };
}
