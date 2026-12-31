import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startEngine } from '../../bot/tests/engine.ts'; // test-only: boots the real engine from the project root
import { createDemoHandler, DEFAULT_DELAY_MS, MAX_DEMO_GAMES, parseOptions } from '../demo/demoGames.ts';

const dirs: string[] = [];
/** A roster file of its own, so a test never touches the one the dev server keeps. */
const rosterFile = () => {
  const dir = mkdtempSync(join(tmpdir(), 'roster-'));
  dirs.push(dir);
  return join(dir, 'bots.json');
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('parseOptions', () => {
  const opts = (q: string) => parseOptions(new URLSearchParams(q));
  it('pauses one second between actions unless told otherwise', () => {
    expect(opts('')).toEqual({ delayMs: DEFAULT_DELAY_MS, startingCash: null });
    expect(DEFAULT_DELAY_MS).toBe(1000);
  });
  it('takes a delay and a starting cash', () => {
    expect(opts('delay=250&cash=300')).toEqual({ delayMs: 250, startingCash: 300 });
    expect(opts('delay=0').delayMs).toBe(0);
  });
  it('ignores nonsense rather than passing it on to the engine', () => {
    expect(opts('delay=-5&cash=abc')).toEqual({ delayMs: 1000, startingCash: null });
    expect(opts('delay=99999999&cash=0')).toEqual({ delayMs: 1000, startingCash: null });
    expect(opts('delay=1.5')).toEqual({ delayMs: 1000, startingCash: null });
  });
});

/** Calls the handler the way the dev server would, and reports what it answered. */
async function hit(handle: ReturnType<typeof createDemoHandler>['handle'], url: string) {
  let status = 0;
  let headers: Record<string, string> = {};
  let body = '';
  let passedOn = false;
  await new Promise<void>((resolve) => {
    const res = {
      writeHead: (s: number, h: Record<string, string>) => { status = s; headers = h; },
      end: (b?: string) => { body = b ?? ''; resolve(); },
    } as unknown as ServerResponse;
    void handle({ url } as IncomingMessage, res, () => { passedOn = true; resolve(); });
  });
  return { status, headers, body, passedOn };
}

describe('/demo', () => {
  let engine: Awaited<ReturnType<typeof startEngine>>;
  beforeAll(async () => {
    // Restricted as the real server is by default: the demo must work under it.
    engine = await startEngine(3100 + Math.floor(Math.random() * 400), { GAME_MODE: 'sandbox' });
  }, 60_000);
  afterAll(async () => {
    await engine.stop();
  });

  // One roster for the whole engine, as in real use: the same names are registered once, then reused.
  const shared = rosterFile();

  const watchList = async () => {
    const reg = (await (await fetch(`${engine.url}/api/v1/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: `Watcher ${Math.random().toString(36).slice(2, 7)}` }) })).json()) as { token: string };
    const res = await fetch(`${engine.url}/api/v1/games`, { headers: { authorization: `Bearer ${reg.token}` } });
    return (await res.json()) as { games: { id: string; phase: string; sandbox: boolean; players: { name: string; token: string }[] }[]; total: number };
  };

  it('leaves every other address alone', async () => {
    const demo = createDemoHandler(engine.url, shared);
    expect((await hit(demo.handle, '/')).passedOn).toBe(true);
    expect((await hit(demo.handle, '/api/v1/games')).passedOn).toBe(true);
    demo.stop();
  });

  it('creates a game of four bots that is under way, and sends the visitor to watch it', { timeout: 60_000 }, async () => {
    const demo = createDemoHandler(engine.url, shared);
    const answer = await hit(demo.handle, '/demo?delay=1000');
    expect(answer.status).toBe(302);
    const id = /^\/#\/game\/(.+)$/.exec(answer.headers.location ?? '')?.[1];
    expect(id).toBeTruthy();

    const { games } = await watchList();
    const game = games.find((g) => g.id === id);
    expect(game, 'the game is on the list of games being played').toBeDefined();
    expect(game!.players).toHaveLength(4);
    expect(game!.players[0]!.token).toBe('dog');
    expect(game!.sandbox).toBe(true);
    expect(game!.phase).not.toBe('lobby');
    expect(demo.running()).toBe(1);
    demo.stop();
  });

  it('plays slowly: about one action a second, not a whole game in a couple of seconds', { timeout: 60_000 }, async () => {
    const demo = createDemoHandler(engine.url, shared);
    const id = /game\/(.+)$/.exec((await hit(demo.handle, '/demo')).headers.location ?? '')![1]!;
    const reg = (await (await fetch(`${engine.url}/api/v1/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: `Timer ${Math.random().toString(36).slice(2, 7)}` }) })).json()) as { token: string };
    const seq = async () => ((await (await fetch(`${engine.url}/api/v1/games/${id}`, { headers: { authorization: `Bearer ${reg.token}` } })).json()) as { state: { eventSeq: number } }).state.eventSeq;
    const before = await seq();
    await new Promise((r) => setTimeout(r, 4000));
    const grew = (await seq()) - before;
    // Each action takes a second, and one action makes a handful of events (a roll and a move, say).
    expect(grew).toBeGreaterThan(0);
    expect(grew).toBeLessThan(40);
    demo.stop();
  });

  it('refuses a sixth game running at once', { timeout: 60_000 }, async () => {
    const demo = createDemoHandler(engine.url, shared);
    for (let i = 0; i < MAX_DEMO_GAMES; i++) expect((await hit(demo.handle, '/demo?delay=10000')).status).toBe(302);
    const sixth = await hit(demo.handle, '/demo?delay=10000');
    expect(sixth.status).toBe(429);
    expect(sixth.body).toMatch(/already running/);
    demo.stop();
  });

  it('says so, instead of hanging, when the engine is not there', async () => {
    const demo = createDemoHandler('http://127.0.0.1:1', shared);
    const answer = await hit(demo.handle, '/demo');
    expect(answer.status).toBe(502);
    expect(answer.body).toMatch(/Is the engine running/);
  });
});
