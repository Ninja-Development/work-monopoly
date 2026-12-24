// Data-only: the standard US Chance and Community Chest decks (16 cards each).
import type { DeckName } from '../types.js';

export type CardEffect =
  /** Advance to a space, collecting the Go salary if passing Go. */
  | { kind: 'move_to'; space: number }
  /** Advance to the nearest railroad or utility (railroad rent doubled; utility rent 10x a new roll). */
  | { kind: 'move_nearest'; target: 'railroad' | 'utility' }
  | { kind: 'move_back'; steps: number }
  | { kind: 'go_to_jail' }
  | { kind: 'collect'; amount: number }
  | { kind: 'pay'; amount: number }
  | { kind: 'collect_from_each'; amount: number }
  | { kind: 'pay_each'; amount: number }
  | { kind: 'repairs'; perHouse: number; perHotel: number }
  | { kind: 'get_out_of_jail_free' };

export interface Card {
  id: string;
  deck: DeckName;
  text: string;
  effect: CardEffect;
}

const chance = (id: string, text: string, effect: CardEffect): Card => ({ id: `chance_${id}`, deck: 'chance', text, effect });
const chest = (id: string, text: string, effect: CardEffect): Card => ({ id: `chest_${id}`, deck: 'community_chest', text, effect });

export const CHANCE_CARDS: readonly Card[] = [
  chance('boardwalk', 'Advance to Boardwalk.', { kind: 'move_to', space: 39 }),
  chance('go', 'Advance to Go. Collect $200.', { kind: 'move_to', space: 0 }),
  chance('illinois', 'Advance to Illinois Avenue. If you pass Go, collect $200.', { kind: 'move_to', space: 24 }),
  chance('st_charles', 'Advance to St. Charles Place. If you pass Go, collect $200.', { kind: 'move_to', space: 11 }),
  chance('utility', 'Advance to the nearest Utility. If unowned you may buy it; if owned, throw the dice and pay the owner 10 times the amount thrown.', { kind: 'move_nearest', target: 'utility' }),
  chance('railroad_a', 'Advance to the nearest Railroad. If unowned you may buy it; if owned, pay the owner twice the rent.', { kind: 'move_nearest', target: 'railroad' }),
  chance('railroad_b', 'Advance to the nearest Railroad. If unowned you may buy it; if owned, pay the owner twice the rent.', { kind: 'move_nearest', target: 'railroad' }),
  chance('dividend', 'Bank pays you a dividend of $50.', { kind: 'collect', amount: 50 }),
  chance('jail_free', 'Get Out of Jail Free.', { kind: 'get_out_of_jail_free' }),
  chance('back_three', 'Go back 3 spaces.', { kind: 'move_back', steps: 3 }),
  chance('go_to_jail', 'Go to Jail. Go directly to Jail, do not pass Go, do not collect $200.', { kind: 'go_to_jail' }),
  chance('repairs', 'Make general repairs on all your property: pay $25 per house and $100 per hotel.', { kind: 'repairs', perHouse: 25, perHotel: 100 }),
  chance('speeding', 'Speeding fine. Pay $15.', { kind: 'pay', amount: 15 }),
  chance('reading', 'Take a trip to Reading Railroad. If you pass Go, collect $200.', { kind: 'move_to', space: 5 }),
  chance('chairman', 'You have been elected Chairman of the Board. Pay each player $50.', { kind: 'pay_each', amount: 50 }),
  chance('building_loan', 'Your building loan matures. Collect $150.', { kind: 'collect', amount: 150 }),
];

export const COMMUNITY_CHEST_CARDS: readonly Card[] = [
  chest('go', 'Advance to Go. Collect $200.', { kind: 'move_to', space: 0 }),
  chest('bank_error', 'Bank error in your favor. Collect $200.', { kind: 'collect', amount: 200 }),
  chest('doctor', "Doctor's fee. Pay $50.", { kind: 'pay', amount: 50 }),
  chest('stock', 'From sale of stock you get $50.', { kind: 'collect', amount: 50 }),
  chest('jail_free', 'Get Out of Jail Free.', { kind: 'get_out_of_jail_free' }),
  chest('go_to_jail', 'Go to Jail. Go directly to Jail, do not pass Go, do not collect $200.', { kind: 'go_to_jail' }),
  chest('holiday_fund', 'Holiday fund matures. Receive $100.', { kind: 'collect', amount: 100 }),
  chest('tax_refund', 'Income tax refund. Collect $20.', { kind: 'collect', amount: 20 }),
  chest('birthday', "It is your birthday. Collect $10 from every player.", { kind: 'collect_from_each', amount: 10 }),
  chest('life_insurance', 'Life insurance matures. Collect $100.', { kind: 'collect', amount: 100 }),
  chest('hospital', 'Hospital fees. Pay $100.', { kind: 'pay', amount: 100 }),
  chest('school', 'School fees. Pay $50.', { kind: 'pay', amount: 50 }),
  chest('consultancy', 'Receive a $25 consultancy fee.', { kind: 'collect', amount: 25 }),
  chest('street_repairs', 'You are assessed for street repairs: pay $40 per house and $115 per hotel.', { kind: 'repairs', perHouse: 40, perHotel: 115 }),
  chest('beauty_contest', 'You have won second prize in a beauty contest. Collect $10.', { kind: 'collect', amount: 10 }),
  chest('inheritance', 'You inherit $100.', { kind: 'collect', amount: 100 }),
];

export const CARDS_BY_DECK: Record<DeckName, readonly Card[]> = {
  chance: CHANCE_CARDS,
  community_chest: COMMUNITY_CHEST_CARDS,
};

export const CARDS_BY_ID: ReadonlyMap<string, Card> = new Map(
  [...CHANCE_CARDS, ...COMMUNITY_CHEST_CARDS].map((c) => [c.id, c]),
);
