import type { GameEvent } from '../engine/index.js';

/**
 * One OpenAPI schema per event type. The field lists are checked against `GameEvent` at compile
 * time, in both directions: adding an event, adding or removing a field, or renaming one without
 * updating this file fails the build. (What each field's *type* is cannot be checked that way;
 * tests/api/eventSchemas.test.ts validates real events from played games against these schemas.)
 */

type Json = Record<string, unknown>;
type EventType = GameEvent['type'];
type EventSpec<K extends EventType> = {
  /** What happened, and when a client will see it. */
  description: string;
  fields: { [F in Exclude<keyof Extract<GameEvent, { type: K }>, 'type'>]: Json };
};

const str = { type: 'string' };
const int = { type: 'integer' };
const bool = { type: 'boolean' };
const nullable = (schema: Json): Json => ({ oneOf: [schema, { type: 'null' }] });
const withDoc = (schema: Json, description: string): Json => ({ ...schema, description });
const player = (what = 'The player involved.'): Json => withDoc(str, what);
const money = (what = 'Whole dollars.'): Json => withDoc(int, what);
const space = (what = 'Board index of the space, 0 (Go) to 39.'): Json => withDoc({ ...int, minimum: 0, maximum: 39 }, what);
const dice = withDoc({ type: 'array', items: { type: 'integer', minimum: 1, maximum: 6 }, minItems: 2, maxItems: 2 }, 'The two dice.');
const deck = { enum: ['chance', 'community_chest'] };
const buildingKind = { enum: ['house', 'hotel'] };
const spaces = (what: string): Json => withDoc({ type: 'array', items: { ...int, minimum: 0, maximum: 39 } }, what);
const phase = (): Json => ({ $ref: '#/components/schemas/GamePhase' });

export const EVENT_SPECS: { [K in EventType]: EventSpec<K> } = {
  game_started: { description: 'The game has begun: the first player is to roll.', fields: {} },
  turn_order_decided: {
    description: 'The opening roll-off is over (sent right after `game_started`). Play goes to the highest roller and then round the table in seating order.',
    fields: {
      rounds: withDoc({
        type: 'array',
        items: { type: 'array', items: { type: 'object', required: ['playerId', 'dice'], properties: { playerId: str, dice } } },
      }, 'Each round of rolls. After a tie only the tied players roll again.'),
      firstPlayerId: player('Who takes the first turn.'),
    },
  },
  dice_rolled: { description: 'A player rolled for their turn.', fields: { playerId: player(), dice, isDouble: bool } },
  player_moved: { description: 'A token moved (also fired when a card or the Go To Jail space moves it).', fields: { playerId: player(), from: space('Where it started.'), to: space('Where it ended.') } },
  passed_go: { description: 'A player passed or landed on Go and collected their salary.', fields: { playerId: player(), amount: money() } },
  property_bought: { description: 'A player bought a property at its list price.', fields: { playerId: player(), spaceIndex: space(), price: money() } },
  property_declined: { description: 'A player declined to buy; the property goes to auction (an `auction_started` event follows when auctions are on).', fields: { playerId: player(), spaceIndex: space() } },
  rent_paid: { description: 'Rent changed hands.', fields: { fromId: player('The tenant.'), toId: player('The owner.'), spaceIndex: space(), amount: money() } },
  tax_paid: { description: 'A player paid a tax to the bank (or into the Free Parking pot).', fields: { playerId: player(), spaceIndex: space(), amount: money() } },
  free_parking_collected: { description: 'A player landed on Free Parking and took the pot (only with the jackpot house rule).', fields: { playerId: player(), amount: money() } },
  sent_to_jail: { description: 'A player was sent to jail without passing Go.', fields: { playerId: player(), reason: { enum: ['go_to_jail_space', 'three_doubles', 'card'] } } },
  card_drawn: { description: 'A Chance or Community Chest card was drawn. Its effect follows as further events.', fields: { playerId: player(), deck, cardId: str, text: withDoc(str, 'The card\'s wording.') } },
  card_dice_rolled: { description: 'Dice thrown for a "pay 10 times the roll" utility card. This is not the turn\'s roll.', fields: { playerId: player(), dice } },
  cash_received: { description: 'A player received cash (a card, a salary, a bounty).', fields: { playerId: player(), amount: money(), fromId: withDoc(nullable(str), 'Who paid, or null for the bank.'), reason: withDoc(str, 'Human-readable.') } },
  cash_paid: { description: 'A player paid cash (a card fee, a fine).', fields: { playerId: player('The payer.'), amount: money(), toIds: withDoc({ type: 'array', items: str }, 'Who received it; empty for the bank.'), reason: withDoc(str, 'Human-readable.') } },
  jail_card_received: { description: 'A player took a Get Out of Jail Free card.', fields: { playerId: player(), deck } },
  jail_card_returned: { description: 'A Get Out of Jail Free card was used or returned to its deck.', fields: { playerId: player(), deck } },
  left_jail: { description: 'A player got out of jail.', fields: { playerId: player(), method: { enum: ['doubles', 'fine', 'card', 'forced_fine'] } } },
  auction_started: { description: 'A property is being auctioned. Bidding goes round the table, one decision each.', fields: { spaceIndex: space(), firstBidderId: player('Who bids first.') } },
  building_auction_started: { description: 'The bank has fewer houses (or hotels) than players who want to build one, so it is auctioned among them.', fields: { kind: buildingKind, firstBidderId: player(), bidders: withDoc({ type: 'array', items: str }, 'Everyone taking part.') } },
  building_auction_won: { description: 'A scarce building was won. The winner holds a credit to place it.', fields: { playerId: player(), kind: buildingKind, amount: money('The winning bid.') } },
  building_auction_unsold: { description: 'Nobody bid on the scarce building.', fields: { kind: buildingKind } },
  auction_bid: { description: 'A bid was made; the turn passes to the next bidder.', fields: { playerId: player(), amount: money() } },
  auction_passed: { description: 'A bidder passed and is out of this auction.', fields: { playerId: player() } },
  auction_turn_started: { description: 'It is this player\'s turn to bid.', fields: { playerId: player(), turnEndsAt: withDoc(nullable(int), 'When they are passed automatically (epoch milliseconds), or null for no limit.') } },
  auction_turn_timed_out: { description: 'The bidder ran out of time and was passed automatically (an `auction_passed` event follows).', fields: { playerId: player() } },
  turn_timer_started: { description: 'The game is waiting on this player until `endsAt`; after that the engine acts for them.', fields: { playerId: player(), phase: phase(), endsAt: withDoc(int, 'Epoch milliseconds.') } },
  turn_timed_out: { description: 'The player ran out of time and the engine took `action` for them (its own events follow).', fields: { playerId: player(), action: withDoc({ $ref: '#/components/schemas/ActionType' }, 'The action taken for them.') } },
  player_forfeited_for_inactivity: { description: 'The player missed too many turns in a row and is being removed (a `player_left` event follows).', fields: { playerId: player(), timeouts: withDoc(int, 'How many timeouts in a row.') } },
  player_joined: { description: 'A player took a seat in the room.', fields: { playerId: player(), name: str } },
  countdown_changed: { description: 'A room\'s start time changed.', fields: { startsAt: withDoc(nullable(int), 'When the game starts (epoch milliseconds), or null when the room is back to waiting for players.') } },
  auction_bid_withdrawn: { description: 'The high bidder left, so their bid no longer stands and bidding reopens from zero.', fields: { playerId: player(), amount: money() } },
  player_left: { description: 'A player left the game. Their assets went to a creditor they owed, or to the bank (their properties are then auctioned).', fields: { playerId: player(), creditorId: withDoc(nullable(str), 'Who received their assets; null for the bank.'), propertiesTransferred: spaces('Properties handed to the creditor.'), cashTransferred: money() } },
  auction_won: { description: 'An auction ended with a winner, who paid the bid and now owns the property.', fields: { playerId: player(), spaceIndex: space(), amount: money() } },
  auction_unsold: { description: 'Everyone passed without a bid; the property stays with the bank.', fields: { spaceIndex: space() } },
  property_mortgaged: { description: 'A property was mortgaged for half its price.', fields: { playerId: player(), spaceIndex: space(), amount: money('Cash received.') } },
  property_unmortgaged: { description: 'A mortgage was lifted.', fields: { playerId: player(), spaceIndex: space(), cost: money('Mortgage value plus 10%.') } },
  building_built: { description: 'A house or hotel was built.', fields: { playerId: player(), spaceIndex: space(), buildings: withDoc({ ...int, minimum: 1, maximum: 5 }, 'The new level: 1-4 houses, 5 = hotel.'), cost: money() } },
  building_sold: { description: 'A building was sold back to the bank for half its cost.', fields: { playerId: player(), spaceIndex: space(), buildings: withDoc({ ...int, minimum: 0, maximum: 4 }, 'The new level: 0-4 houses.'), refund: money() } },
  fine_paid: { description: 'A player paid the $50 jail fine.', fields: { playerId: player(), amount: money() } },
  debt_incurred: { description: 'A player cannot cover a payment and must raise the money (mortgage, sell buildings) or go bankrupt. See `state.debts`.', fields: { debtorId: player(), creditorId: withDoc(nullable(str), 'Who is owed; null for the bank.'), amount: money(), reason: withDoc(str, 'Human-readable.') } },
  player_bankrupt: { description: 'A player is out of the game; their assets went to the creditor or the bank.', fields: { playerId: player(), creditorId: withDoc(nullable(str), 'Who received their assets; null for the bank.'), propertiesTransferred: spaces('Properties handed to the creditor.'), cashTransferred: money() } },
  game_over: { description: 'One player is left. `state.winnerId` and `state.placements` are set and the game is `finished`. The points are added to the leaderboard in the same step.', fields: { winnerId: player('The winner.'), placements: withDoc({ type: 'array', items: { $ref: '#/components/schemas/Placement' } }, 'Final places, 1st to last, with the leaderboard points each earned.') } },
  trade_proposed: { description: 'A trade was offered. The recipient can accept or reject it until it expires.', fields: { trade: { $ref: '#/components/schemas/Trade' } } },
  trade_accepted: { description: 'The recipient accepted and the assets changed hands.', fields: { trade: { $ref: '#/components/schemas/Trade' } } },
  trade_rejected: { description: 'The recipient rejected a trade.', fields: { tradeId: str, byPlayerId: player('Who rejected it.') } },
  trade_cancelled: { description: 'A trade is no longer open: withdrawn by its proposer, no longer possible (the assets moved), or expired.', fields: { tradeId: str, reason: { enum: ['withdrawn', 'no_longer_valid', 'expired'] } } },
  game_restarted: { description: 'The tournament organiser restarted the game: everyone who is still seated starts again from scratch with the starting cash, a fresh board and shuffled decks. Events from `game_started` follow. Discard what you knew of the old game.', fields: {} },
  game_aborted: { description: 'The tournament organiser ended the game. It is `finished` with no winner and no placements, and nobody is scored.', fields: {} },
  turn_ended: { description: 'A player ended their turn.', fields: { playerId: player() } },
};

/** `dice_rolled` -> `DiceRolledEvent` */
export const eventSchemaName = (type: string): string => type.split('_').map((w) => w[0]!.toUpperCase() + w.slice(1)).join('') + 'Event';

/** The component schemas: one per event type, plus `Event`, the union a client switches on by `type`. */
export function eventComponents(): Record<string, Json> {
  const out: Record<string, Json> = {};
  const types = Object.keys(EVENT_SPECS) as EventType[];
  for (const type of types) {
    const { description, fields } = EVENT_SPECS[type] as { description: string; fields: Record<string, Json> };
    out[eventSchemaName(type)] = {
      type: 'object',
      description,
      required: ['type', ...Object.keys(fields)],
      properties: { type: { const: type }, ...fields },
      additionalProperties: false,
    };
  }
  out.Event = {
    description: 'Something that happened while applying an action, in order, so clients can animate and log without diffing state. Switch on `type`; each type has its own schema.',
    oneOf: types.map((t) => ({ $ref: `#/components/schemas/${eventSchemaName(t)}` })),
    discriminator: { propertyName: 'type', mapping: Object.fromEntries(types.map((t) => [t, `#/components/schemas/${eventSchemaName(t)}`])) },
  };
  return out;
}
