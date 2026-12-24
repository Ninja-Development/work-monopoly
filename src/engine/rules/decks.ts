import { CARDS_BY_DECK } from '../data/cards.js';
import type { RandomSource } from '../random.js';
import type { DeckName, DeckState, GameEvent, GameState, PlayerId } from '../types.js';

export function freshDecks(): Record<DeckName, DeckState> {
  const deck = (name: DeckName): DeckState => ({ drawPile: CARDS_BY_DECK[name].map((c) => c.id), jailCardHolder: null });
  return { chance: deck('chance'), community_chest: deck('community_chest') };
}

export function shuffleDecks(state: GameState, random: RandomSource): GameState {
  return {
    ...state,
    decks: {
      chance: { ...state.decks.chance, drawPile: random.shuffle(state.decks.chance.drawPile) },
      community_chest: { ...state.decks.community_chest, drawPile: random.shuffle(state.decks.community_chest.drawPile) },
    },
  };
}

function jailCardId(deck: DeckName): string {
  return CARDS_BY_DECK[deck].find((c) => c.effect.kind === 'get_out_of_jail_free')!.id;
}

/**
 * Puts Get Out of Jail Free cards the player holds back at the bottom of their decks.
 * `limit` caps how many are returned (using a card returns one; a bankruptcy returns all).
 */
export function returnJailCards(
  state: GameState,
  playerId: PlayerId,
  limit = Infinity,
): { state: GameState; events: GameEvent[] } {
  let next = state;
  const events: GameEvent[] = [];
  for (const deck of ['chance', 'community_chest'] as const) {
    const d = next.decks[deck];
    if (d.jailCardHolder !== playerId || events.length >= limit) continue;
    next = { ...next, decks: { ...next.decks, [deck]: { drawPile: [...d.drawPile, jailCardId(deck)], jailCardHolder: null } } };
    events.push({ type: 'jail_card_returned', playerId, deck });
  }
  return { state: next, events };
}

/** Hands every Get Out of Jail Free card held by `fromId` to `toId` (after a bankruptcy). */
export function transferJailCards(state: GameState, fromId: PlayerId, toId: PlayerId): GameState {
  const decks = { ...state.decks };
  for (const deck of ['chance', 'community_chest'] as const) {
    if (decks[deck].jailCardHolder === fromId) decks[deck] = { ...decks[deck], jailCardHolder: toId };
  }
  return { ...state, decks };
}
