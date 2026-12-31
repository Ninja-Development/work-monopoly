// A breaker that finds nothing is only worth something if it would notice a fault. These plant some.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkState } from '../src/oracle/invariants.js';
import { PROPERTIES } from '../src/oracle/rulebook.js';
import { checkTransition } from '../src/oracle/transition.js';
import type { Event, State, View } from '../src/oracle/view.js';
import { configSchema, startRun } from '../src/runner.js';

const player = (id: string) => ({ id, name: id, cash: 1500, position: 0, inJail: false, jailTurns: 0, getOutOfJailCards: 0, buildingCredits: { houses: 0, hotels: 0 }, bankrupt: false, left: false });
const state = (): State => ({
  id: 'g', phase: 'awaiting_roll', options: { startingCash: 1500, freeParkingJackpot: false, auctionsEnabled: true, maxPlayers: 2 }, players: [player('a'), player('b')], currentPlayerIndex: 0,
  properties: PROPERTIES.map((p) => ({ spaceIndex: p.index, ownerId: null, mortgaged: false, buildings: 0 })), bank: { houses: 32, hotels: 12 }, consecutiveDoubles: 0, winnerId: null, placements: [],
  lastRoll: null, debts: [], freeParkingPot: 0, auction: null, pendingAuctions: [], decks: { chance: { cardsInDrawPile: 16, jailCardHolder: null }, community_chest: { cardsInDrawPile: 16, jailCardHolder: null } }, trades: [], eventSeq: 0,
});
const view = (s: State): View => ({ state: s, availableActions: { a: ['roll_dice'], b: [] }, actionTargets: { a: {}, b: {} } });
const keys = (s: State) => checkState(view(s)).map((p) => p.key);
const own = (s: State, owner: string, ...spaces: number[]) => spaces.forEach((i) => (s.properties.find((p) => p.spaceIndex === i)!.ownerId = owner));
const after = (before: State, change: (s: State) => void, events: Event[]) => {
  const next = structuredClone(before);
  change(next);
  next.eventSeq += events.length;
  return next;
};

describe('state checks', () => {
  it('accepts a fresh game', () => {
    expect(keys(state())).toEqual([]);
  });

  it('notices negative money, lost houses and uneven building', () => {
    const s = state();
    s.players[1]!.cash = -5;
    own(s, 'a', 1, 3);
    s.properties.find((p) => p.spaceIndex === 1)!.buildings = 3;
    expect(keys(s)).toEqual(expect.arrayContaining(['state:cash', 'state:uneven', 'state:house-supply']));
  });

  it('notices a legal move the engine does not offer', () => {
    const s = state();
    own(s, 'a', 1);
    expect(keys(s)).toContain('state:targets-missing:mortgage_property');
  });
});

describe('transition checks', () => {
  it('notices money that no event explains', () => {
    const before = state();
    const events = [{ type: 'property_mortgaged', playerId: 'a', spaceIndex: 1, amount: 30 }];
    const good = after(before, (s) => (s.players[0]!.cash += 30), events);
    const bad = after(before, (s) => (s.players[0]!.cash += 60), events);
    expect(checkTransition({ before, after: good, events, action: 'mortgage_property', actorId: 'a' })).toEqual([]);
    expect(checkTransition({ before, after: bad, events, action: 'mortgage_property', actorId: 'a' }).map((p) => p.category)).toContain('money');
  });

  it('notices the wrong rent on a full colour set', () => {
    const before = state();
    own(before, 'b', 1, 3);
    const events = [{ type: 'rent_paid', fromId: 'a', toId: 'b', spaceIndex: 1, amount: 2 }];
    const next = after(before, (s) => ((s.players[0]!.cash -= 2), (s.players[1]!.cash += 2)), events);
    expect(checkTransition({ before, after: next, events, action: 'other', actorId: 'a' }).map((p) => p.key)).toContain('price:street rent');
  });
});

describe('a whole run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'breaker-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('attacks a real engine and writes a report', async () => {
    const run = startRun(configSchema.parse({ suites: ['access', 'gameplay'], games: 2, steps: 80 }), dir);
    await run.done;
    expect(run.status).toBe('finished');
    expect(run.log.attempts).toBeGreaterThan(100);
    expect(run.log.coverage.dice_rolled).toBeGreaterThan(0);
    const report = readFileSync(join(run.log.dir, 'report.md'), 'utf8');
    expect(report).toContain('# Breaker report');
    // Every player's secret token is replaced by a placeholder before it is written down.
    const attempts = readFileSync(join(run.log.dir, 'attempts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { who: string; headers: { authorization?: string } });
    const sent = attempts.filter((a) => a.who !== 'nobody' && a.headers.authorization);
    expect(sent.length).toBeGreaterThan(0);
    for (const a of sent) expect(a.headers.authorization).toMatch(/^Bearer <token:/);
  }, 120_000);
});
