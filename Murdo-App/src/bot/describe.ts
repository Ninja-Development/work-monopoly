import { spaceName } from './board.js';
import type { GameEvent } from './types.js';

/** One readable line per event, or null for events not worth showing. */
export function describe(event: GameEvent, names: ReadonlyMap<string, string>): string | null {
  if (event.type === 'turn_timer_started' || event.type === 'auction_turn_started' || event.type === 'countdown_changed') {
    return null;
  }
  const who = (id: unknown) => (typeof id === 'string' ? (names.get(id) ?? 'someone') : 'the bank');
  const at = () => spaceName(Number(event.spaceIndex));
  switch (event.type) {
    case 'dice_rolled': return `${who(event.playerId)} rolled ${(event.dice as number[]).join(' + ')}`;
    case 'player_moved': return `${who(event.playerId)} moved to ${spaceName(Number(event.to))}`;
    case 'property_bought': return `${who(event.playerId)} bought ${at()} for $${event.price}`;
    case 'rent_paid': return `${who(event.fromId)} paid ${who(event.toId)} $${event.amount} rent for ${at()}`;
    case 'auction_started': return `Auction started for ${at()}`;
    case 'auction_bid': return `${who(event.playerId)} bid $${event.amount}`;
    case 'auction_won': return `${who(event.playerId)} won ${at()} for $${event.amount}`;
    case 'building_built': return `${who(event.playerId)} built on ${at()}`;
    case 'building_sold': return `${who(event.playerId)} sold a building on ${at()}`;
    case 'property_mortgaged': return `${who(event.playerId)} mortgaged ${at()}`;
    case 'property_unmortgaged': return `${who(event.playerId)} unmortgaged ${at()}`;
    case 'card_drawn': return `${who(event.playerId)} drew: ${event.text}`;
    case 'player_bankrupt': return `${who(event.playerId)} went bankrupt`;
    case 'game_over': return `Game over: ${who(event.winnerId)} won`;
    default: {
      const subject = event.playerId ?? event.debtorId;
      const amount = typeof event.amount === 'number' ? ` ($${event.amount})` : '';
      const text = event.type.replaceAll('_', ' ');
      return `${typeof subject === 'string' ? `${who(subject)}: ` : ''}${text}${amount}`;
    }
  }
}
