// The app against the real engine, started as a separate process: it is reached over HTTP only.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { BotRunner } from '../src/bot/runner.js';
import { defaultSettings } from '../src/settings.js';
import { Batch } from '../src/bot/batch.js';
import { StatsDb } from '../src/stats/db.js';
import { batches, recentGames, report, winRange } from '../src/stats/report.js';
import { Store } from '../src/store.js';
import { createDashboard } from '../src/web/server.js';

const ENGINE_PORT = 3917;
const root = fileURLToPath(new URL('../..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'murdo-app-'));
let engine: ChildProcess;
let fileStats: StatsDb | undefined;

beforeAll(async () => {
  engine = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: root,
    env: { ...process.env, PORT: String(ENGINE_PORT), STORAGE: 'memory', RATE_LIMIT_REQUESTS_PER_MINUTE: '0', GAME_MODE: 'any' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://localhost:${ENGINE_PORT}/health`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('engine did not start');
});

afterAll(() => {
  engine.kill();
  fileStats?.close();
  rmSync(dir, { recursive: true, force: true });
});

test('plays whole practice games by itself without the engine refusing its moves', async () => {
  const store = new Store(join(dir, 'state.json'));
  store.saveSettings({
    ...defaultSettings(),
    engineUrl: `http://localhost:${ENGINE_PORT}`,
    name: 'Tester',
    moveDelayMs: 0,
    opponentDelayMs: 0,
    keepPlaying: true,
    maxGames: 2,
  });
  const stats = (fileStats = new StatsDb(join(dir, 'stats.db')));
  const runner = new BotRunner(store, stats);
  const refused = new Set<string>();
  // Signing in and listing rooms must not start anything.
  expect((await runner.lobby()).activeGameId).toBeNull();
  expect(runner.running).toBe(false);
  runner.start({ kind: 'practice', opponents: 3 });
  while (runner.running) {
    for (const line of runner.log) if (line.text.startsWith('Engine refused')) refused.add(line.text);
    await new Promise((r) => setTimeout(r, 100));
  }
  expect(runner.error).toBeNull();
  const games = recentGames(stats);
  expect(games).toHaveLength(2);
  expect(games.every((g) => g.place !== null)).toBe(true);
  // A game the bot went out of early is followed until it ends.
  for (let i = 0; i < 300 && recentGames(stats).some((g) => g.status === 'playing'); i++) {
    await runner.sync();
    await new Promise((r) => setTimeout(r, 200));
  }
  for (const game of recentGames(stats)) {
    // The engine ends a practice room without a winner when the only person goes out.
    expect(['finished', 'aborted']).toContain(game.status);
    expect(game.gameMinutes).not.toBeNull();
    const places = stats.all('SELECT place, turn_order FROM players WHERE game_id = ? ORDER BY place', String(game.gameId));
    expect(places).toHaveLength(4);
    if (game.status === 'finished') {
      expect(game.winner).toBeTruthy();
      expect(places.map((p) => p.place)).toEqual([1, 2, 3, 4]);
    }
    // Every event is stored once, with none missing.
    const seqs = stats.one('SELECT COUNT(*) AS n, MAX(seq) AS max FROM events WHERE game_id = ?', String(game.gameId));
    expect(seqs?.n).toBe(seqs?.max);
  }
  const summary = report(stats);
  expect(summary.overall[0]?.games).toBe(2);
  expect(summary.byStrategy.length).toBeGreaterThan(0);
  expect(stats.one('SELECT COUNT(*) AS n FROM moves')?.n).toBeGreaterThan(0);
  // A move can arrive just as the game ends or a timer fires; anything else is a bug.
  expect([...refused].filter((t) => !/over|finished/i.test(t))).toEqual([]);
}, 240_000);

test('registers as Murdo, waits in a room it creates, and plays a second player who joins it', async () => {
  const bot = (file: string, name: string, stats: StatsDb) => {
    const store = new Store(join(dir, file));
    store.saveSettings({ ...defaultSettings(), engineUrl: `http://localhost:${ENGINE_PORT}`, name, moveDelayMs: 0 });
    return new BotRunner(store, stats);
  };
  const hostStats = new StatsDb(':memory:');
  const host = bot('host.json', defaultSettings().name, hostStats);
  const guest = bot('guest.json', 'Guest', new StatsDb(':memory:'));
  expect(defaultSettings().name).toBe('Murdo');

  host.start({ kind: 'create', maxPlayers: 2 });
  let rooms = (await guest.lobby()).rooms;
  for (let i = 0; i < 100 && !rooms.some((r) => r.playerCount === 1); i++) {
    await new Promise((r) => setTimeout(r, 100));
    rooms = (await guest.lobby()).rooms;
  }
  const room = rooms.find((r) => r.players.some((p) => p.name === 'Murdo'));
  expect(room).toBeDefined();

  guest.start({ kind: 'join', gameId: room?.id ?? '' });
  // Two copies of the same strategy need not ever finish, so check the game moves well along, then stop.
  const moved = () => (host.view?.state.eventSeq ?? 0) > 300 || host.view?.state.phase === "finished";
  while (!moved()) await new Promise((r) => setTimeout(r, 100));
  expect(host.view?.state.players.map((p) => p.name).sort()).toEqual(["Guest", "Murdo"]);
  expect([host.error, guest.error]).toEqual([null, null]);
  await Promise.all([host.stop(), guest.stop()]);

  // The game ends while the host is not watching; following it up records the winner.
  if (recentGames(hostStats)[0]?.status === 'playing') {
    await guest.confirmLeave((await guest.askToLeave()).confirmationCode);
    await host.sync();
  }
  const [game] = recentGames(hostStats);
  expect(game).toMatchObject({ status: 'finished', winner: 'Murdo', place: 1, players: 2 });
  expect(report(hostStats).properties.length).toBeGreaterThan(0);
}, 120_000);

test('stops with a message when a game cannot be joined', async () => {
  const store = new Store(join(dir, 'lost.json'));
  store.saveSettings({ ...defaultSettings(), engineUrl: `http://localhost:${ENGINE_PORT}`, name: 'Lost' });
  const runner = new BotRunner(store, new StatsDb(':memory:'));
  runner.start({ kind: 'join', gameId: 'no-such-game' });
  while (runner.running) await new Promise((r) => setTimeout(r, 100));
  expect(runner.error).not.toBeNull();
});

test('a batch compares the values of a setting', async () => {
  const store = new Store(join(dir, 'batch.json'));
  store.saveSettings({ ...defaultSettings(), engineUrl: `http://localhost:${ENGINE_PORT}`, name: 'Batcher' });
  const stats = new StatsDb(':memory:');
  const runner = new BotRunner(store, stats);
  const batch = new Batch(runner, store, stats);

  await batch.start({ setting: 'cashReserve', values: [0, 400], games: 2, opponents: 1 });
  while (batch.progress.running) await new Promise((r) => setTimeout(r, 100));
  expect(batch.progress).toMatchObject({ done: 4, total: 4, error: null });
  const [result] = batches(stats);
  expect(result?.results.map((r) => [r.value, r.games + Number(r.unfinished)])).toEqual([['0', 2], ['400', 2]]);
  // The saved settings are left alone.
  expect(store.settings.strategy.cashReserve).toBe(defaultSettings().strategy.cashReserve);

  // Stopping discards the game in progress and frees the bot.
  await batch.start({ setting: 'trading', values: [true, false], games: 50, opponents: 3 });
  await new Promise((r) => setTimeout(r, 500));
  await batch.stop();
  expect(batch.progress.running).toBe(false);
  expect((await runner.lobby()).activeGameId).toBeNull();
}, 240_000);

test('the win-rate range narrows as games are added', () => {
  expect(winRange(0, 0)).toEqual([0, 100]);
  expect(winRange(5, 10)).toEqual([24, 76]);
  expect(winRange(500, 1000)).toEqual([47, 53]);
});

test('the dashboard serves status, validates settings and refuses foreign requests', async () => {
  const store = new Store(join(dir, 'ui.json'));
  // Point at the test engine: saving settings asks the engine whether the bot is in a game.
  const settings = { ...defaultSettings(), engineUrl: `http://localhost:${ENGINE_PORT}`, name: 'Dash' };
  store.saveSettings(settings);
  const server = createDashboard(store, new BotRunner(store, new StatsDb(':memory:')), new StatsDb(':memory:'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  const url = `http://127.0.0.1:${port}`;
  const put = (body: unknown, type = 'application/json') =>
    fetch(`${url}/api/settings`, { method: 'PUT', headers: { 'content-type': type }, body: JSON.stringify(body) });

  expect((await fetch(`${url}/`)).status).toBe(200);
  expect((await (await fetch(`${url}/api/status`)).json() as { status: string }).status).toBe('idle');
  expect((await put({ ...settings, moveDelayMs: -1 })).status).toBe(400);
  expect((await put(settings, 'text/plain')).status).toBe(415);
  expect((await put({ ...settings, piece: 'hat' })).status).toBe(200);
  expect(new Store(join(dir, 'ui.json')).settings.piece).toBe('hat');

  // Seated in a game (here, alone in a waiting room), the settings are locked.
  const play = await fetch(`${url}/api/play`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'create', maxPlayers: 4 }),
  });
  expect(play.status).toBe(200);
  expect((await put(settings)).status).toBe(409);
  // Starting returns at once: wait until the bot has its seat before stopping.
  while (((await (await fetch(`${url}/api/lobby`)).json()) as { activeGameId: string | null }).activeGameId === null) {
    await new Promise((r) => setTimeout(r, 100));
  }
  await fetch(`${url}/api/stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  expect((await put(settings)).status).toBe(409);
  server.close();
});

test('after a restart, a resumed game is followed by another when set to keep playing', async () => {
  const file = join(dir, 'crash.json');
  const settings = { ...defaultSettings(), engineUrl: `http://localhost:${ENGINE_PORT}`, name: 'Crasher', moveDelayMs: 0, opponentDelayMs: 0, keepPlaying: true, maxGames: 2 };
  const stats = new StatsDb(':memory:');
  const first = new Store(file);
  first.saveSettings(settings);
  const before = new BotRunner(first, stats);
  before.start({ kind: 'practice', opponents: 3 });
  while ((before.view?.state.eventSeq ?? 0) < 20) await new Promise((r) => setTimeout(r, 20));
  await before.stop();

  // A new process: nothing is remembered but what is on disk.
  const after = new BotRunner(new Store(file), stats);
  after.start({ kind: 'resume' });
  while (after.running) await new Promise((r) => setTimeout(r, 100));
  expect(after.error).toBeNull();
  expect(recentGames(stats)).toHaveLength(2);
}, 240_000);
