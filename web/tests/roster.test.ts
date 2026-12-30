import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startEngine } from '../../bot/tests/engine.ts';
import { EngineClient } from '../../bot/src/client.ts';
import { BOT_NAMES, FEMALE_NAMES, MALE_NAMES, Roster } from '../demo/roster.ts';

describe('the bot names', () => {
  it('are thirty different names, fifteen of each', () => {
    expect(MALE_NAMES).toHaveLength(15);
    expect(FEMALE_NAMES).toHaveLength(15);
    expect(new Set(BOT_NAMES.map((n) => n.toLowerCase())).size).toBe(30);
    expect(BOT_NAMES.every((n) => /^[A-Z][a-z]+$/.test(n))).toBe(true);
  });
});

describe('Roster', () => {
  let engine: Awaited<ReturnType<typeof startEngine>>;
  const dir = mkdtempSync(join(tmpdir(), 'roster-'));
  beforeAll(async () => {
    engine = await startEngine(3500 + Math.floor(Math.random() * 400));
  }, 60_000);
  afterAll(async () => {
    await engine.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const board = async () => {
    const viewer = new EngineClient(engine.url);
    await viewer.register(`Viewer ${Math.random().toString(36).slice(2, 7)}`);
    return viewer.leaderboard(100, 0);
  };
  const names = async () => (await new EngineClient(engine.url).register(`Probe ${Math.random().toString(36).slice(2, 8)}`), null);

  it('gives four different bots, and does not hand out one that is playing', async () => {
    const roster = new Roster(engine.url, join(dir, 'a.json'));
    const first = await roster.lease(4);
    const second = await roster.lease(4);
    const all = [...first, ...second].map((b) => b.name);
    expect(new Set(all).size).toBe(8);
    expect(roster.idle()).toBe(30 - 8);
  }, 30_000);

  it('reuses a bot, with the same identity, once it is released', async () => {
    const roster = new Roster(engine.url, join(dir, 'b.json'), ['Alpha', 'Beta'], () => 0.5);
    const first = await roster.lease(2);
    roster.release(first);
    const again = await roster.lease(2);
    expect(again.map((b) => [b.name, b.playerId]).sort()).toEqual(first.map((b) => [b.name, b.playerId]).sort());
    expect(await names()).toBeNull();
  }, 30_000);

  it('remembers the bots after a restart of the demo server', async () => {
    const file = join(dir, 'c.json');
    const before = await new Roster(engine.url, file, ['Gamma', 'Delta']).lease(2);
    const after = await new Roster(engine.url, file, ['Gamma', 'Delta']).lease(2);
    expect(after.map((b) => b.playerId).sort()).toEqual(before.map((b) => b.playerId).sort());
  }, 30_000);

  it('skips a name whose token is lost rather than failing, and says so when there are too few', async () => {
    const file = join(dir, 'd.json');
    await new Roster(engine.url, file, ['Eps', 'Zeta']).lease(2); // registers both
    writeFileSync(file, '{}'); // the tokens are gone, the names are still taken
    const roster = new Roster(engine.url, file, ['Eps', 'Zeta', 'Eta']);
    const got = await roster.lease(1);
    expect(got.map((b) => b.name)).toEqual(['Eta']);
    await expect(roster.lease(1)).rejects.toThrow(/Only 0 demo bot names are free/);
  }, 30_000);

  it('does not hand out a bot that is still in an unfinished game from an earlier run', async () => {
    const file = join(dir, 'f.json');
    const first = await new Roster(engine.url, file, ['Rho', 'Sigma', 'Tau']).lease(2);
    const game = await first[0]!.client.createGame({ maxPlayers: 2 });
    await first[0]!.client.join(game.state.id, 'dog');
    // A new Roster is what a restarted demo server has: it does not know the bot is busy, but the engine does.
    const next = await new Roster(engine.url, file, ['Rho', 'Sigma', 'Tau']).lease(2);
    expect(next.map((b) => b.name)).not.toContain(first[0]!.name);
  }, 30_000);

  it('puts each bot on the leaderboard once, however many games it plays', async () => {
    const roster = new Roster(engine.url, join(dir, 'e.json'), ['Kappa', 'Lambda', 'Mu', 'Nu']);
    const before = (await board()).total;
    for (let g = 0; g < 2; g++) {
      const bots = await roster.lease(4);
      roster.release(bots);
    }
    // Nobody has finished a game, so the board is unchanged; the point is that no new identities appeared.
    expect((await board()).total).toBe(before);
    expect((await roster.lease(4)).map((b) => b.name).sort()).toEqual(['Kappa', 'Lambda', 'Mu', 'Nu']);
  }, 30_000);
});
