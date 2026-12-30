import { Ajv } from 'ajv';
import { describe, expect, it } from 'vitest';
import { buildOpenApiDocument } from '../../src/api/openapi.js';
import { EVENT_SPECS, eventSchemaName } from '../../src/api/eventSchemas.js';
import type { GameEvent } from '../../src/engine/index.js';
import { playOverHttp, type J } from './botGame.js';

const doc = buildOpenApiDocument() as { components: { schemas: Record<string, J> } };

/** Validates a value against a named component schema of the document, the way a client's validator would. */
function validator() {
  const ajv = new Ajv({ strict: false, allErrors: true });
  ajv.addSchema({ $id: 'spec', components: doc.components });
  return (name: string) => {
    const validate = ajv.getSchema(`spec#/components/schemas/${name}`);
    if (!validate) throw new Error(`no schema ${name}`);
    return (value: unknown) => ({ ok: validate(value) as boolean, errors: ajv.errorsText(validate.errors) });
  };
}

/** Events the bot games rarely or never produce (timers, forfeits, shortage auctions...), checked from samples instead. */
const SAMPLES: GameEvent[] = [
  { type: 'game_restarted' },
  { type: 'game_aborted' },
  { type: 'turn_order_decided', rounds: [[{ playerId: 'p', dice: [3, 4] }, { playerId: 'q', dice: [3, 4] }], [{ playerId: 'p', dice: [1, 2] }, { playerId: 'q', dice: [6, 5] }]], firstPlayerId: 'q' },
  { type: 'free_parking_collected', playerId: 'p', amount: 120 },
  { type: 'card_dice_rolled', playerId: 'p', dice: [2, 5] },
  { type: 'jail_card_returned', playerId: 'p', deck: 'chance' },
  { type: 'building_auction_started', kind: 'house', firstBidderId: 'p', bidders: ['p', 'q'] },
  { type: 'building_auction_won', playerId: 'p', kind: 'hotel', amount: 90 },
  { type: 'building_auction_unsold', kind: 'house' },
  { type: 'auction_turn_started', playerId: 'p', turnEndsAt: 1_700_000_000_000 },
  { type: 'auction_turn_started', playerId: 'p', turnEndsAt: null },
  { type: 'auction_turn_timed_out', playerId: 'p' },
  { type: 'turn_timer_started', playerId: 'p', phase: 'awaiting_roll', endsAt: 1_700_000_000_000 },
  { type: 'turn_timed_out', playerId: 'p', action: 'roll_dice' },
  { type: 'player_forfeited_for_inactivity', playerId: 'p', timeouts: 6 },
  { type: 'auction_bid_withdrawn', playerId: 'p', amount: 40 },
  { type: 'player_left', playerId: 'p', creditorId: null, propertiesTransferred: [1, 3], cashTransferred: 250 },
  { type: 'player_left', playerId: 'p', creditorId: 'q', propertiesTransferred: [], cashTransferred: 0 },
  { type: 'countdown_changed', startsAt: null },
];

describe('per-event schemas', () => {
  it('has a described schema for every event type, and Event is the union of them', () => {
    const types = Object.keys(EVENT_SPECS);
    expect(types.length).toBeGreaterThan(40);
    for (const type of types) {
      const schema = doc.components.schemas[eventSchemaName(type)]!;
      expect(schema, type).toBeDefined();
      expect(schema.description, type).toEqual(expect.any(String));
      expect(schema.properties.type).toEqual({ const: type });
      expect(schema.additionalProperties).toBe(false);
    }
    const union = doc.components.schemas.Event!;
    expect(union.oneOf).toHaveLength(types.length);
    expect(Object.keys(union.discriminator.mapping).sort()).toEqual([...types].sort());
  });

  it('accepts what the engine really emits: every event of several whole games validates', { timeout: 120_000 }, async () => {
    const validEvent = validator()('Event');
    const seen = new Set<string>();
    for (const [seed, players] of [[101, 2], [102, 3], [103, 4], [105, 3], [106, 2], [107, 4]] as const) {
      const { feed } = await playOverHttp(seed, players);
      for (const { event } of feed) {
        const { ok, errors } = validEvent(event);
        expect(ok, `${JSON.stringify(event)}: ${errors}`).toBe(true);
        seen.add(event.type);
      }
    }
    // The games must have exercised a wide range of events, not just rolls.
    expect(seen.size).toBeGreaterThanOrEqual(30);
        // ...and the rest are covered by the samples, so a new event type cannot go unchecked.
    const validate = validEvent;
    for (const event of SAMPLES) {
      const { ok, errors } = validate(event);
      expect(ok, `${JSON.stringify(event)}: ${errors}`).toBe(true);
      seen.add(event.type);
    }
    expect(Object.keys(EVENT_SPECS).filter((x) => !seen.has(x))).toEqual([]);
    for (const type of ['dice_rolled', 'rent_paid', 'auction_won', 'trade_accepted', 'player_bankrupt', 'game_over']) expect(seen.has(type), type).toBe(true);
  });

  it('rejects events with a missing field, an extra field or a wrong type', () => {
    const check = validator()('Event');
    expect(check({ type: 'dice_rolled', playerId: 'p', dice: [3, 4], isDouble: false }).ok).toBe(true);
    expect(check({ type: 'dice_rolled', playerId: 'p', dice: [3, 4] }).ok).toBe(false); // missing isDouble
    expect(check({ type: 'dice_rolled', playerId: 'p', dice: [3, 4], isDouble: false, extra: 1 }).ok).toBe(false);
    expect(check({ type: 'dice_rolled', playerId: 'p', dice: [3, 7], isDouble: false }).ok).toBe(false); // a die only goes to 6
    expect(check({ type: 'rent_paid', fromId: 'a', toId: 'b', spaceIndex: 40, amount: 5 }).ok).toBe(false); // no such space
    expect(check({ type: 'not_an_event' }).ok).toBe(false);
  });
});
