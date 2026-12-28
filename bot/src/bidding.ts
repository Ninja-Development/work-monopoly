import { GROUPS, PROPERTIES } from './board.js';
import type { GameState } from './types.js';

/** Why the bot wants a property: it finishes a set of its own, stops someone else finishing theirs, or adds to a set it has started. */
export type Interest = 'completes' | 'blocks' | 'grows';

/** The most the bot will pay for each kind of interest, as a multiple of the list price. */
export const WORTH: Readonly<Record<Interest, number>> = { completes: 1.5, blocks: 1.25, grows: 1 };

/** The bot never bids its cash below this, so winning an auction cannot leave it unable to pay the next rent. */
export const RESERVE = 100;

/** How much a bid goes up by, unless that would pass what the bot is willing to pay. (The engine only asks for $1.) */
export const STEP = 10;

/** Who owns each space, or null for the bank. */
const ownerOf = (state: GameState, space: number) => state.properties.find((p) => p.spaceIndex === space)?.ownerId ?? null;

/** Every reason the bot has to want this property, or none. */
export function interests(state: GameState, myId: string, space: number): Interest[] {
  const info = PROPERTIES[space];
  if (!info) return [];
  const others = GROUPS[info.group].filter((i) => i !== space);
  const owners = others.map((i) => ownerOf(state, i));
  const mine = owners.filter((o) => o === myId).length;
  const found: Interest[] = [];
  if (mine === others.length) found.push('completes'); // the rest of the set is already mine
  // Someone else holds every other space in the set: this one would hand them the full set.
  const rivals = new Set(state.players.filter((p) => p.id !== myId && !p.bankrupt && !p.left).map((p) => p.id));
  if (others.length > 0 && owners[0] && rivals.has(owners[0]) && owners.every((o) => o === owners[0])) found.push('blocks');
  if (mine > 0 && mine < others.length) found.push('grows');
  return found;
}

/**
 * What to bid in the current auction, or null to pass. The bot only wants a property that completes or
 * adds to a set it owns, or that would complete another player's set. It pays up to a multiple of the list
 * price for that (see WORTH), never so much that its cash drops below RESERVE, and raises by STEP at a time.
 */
export function auctionBid(state: GameState, myId: string): number | null {
  const auction = state.auction;
  if (!auction || auction.kind !== 'property' || auction.spaceIndex === null) return null; // houses and hotels: pass
  if (auction.highBidderId === myId) return null; // already winning: do not bid against yourself
  const price = PROPERTIES[auction.spaceIndex]?.price;
  const wanted = interests(state, myId, auction.spaceIndex);
  const cash = state.players.find((p) => p.id === myId)?.cash ?? 0;
  if (price === undefined || wanted.length === 0) return null;

  const worth = Math.floor(price * Math.max(...wanted.map((w) => WORTH[w])));
  const limit = Math.min(worth, cash - RESERVE);
  if (limit <= auction.highBid) return null; // too dear
  return Math.min(limit, auction.highBid + STEP);
}
