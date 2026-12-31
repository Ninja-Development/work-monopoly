/**
 * A testing aid: GET /demo creates a sandbox game of four bots, and redirects to it so the game can be watched.
 *
 * Bots cannot run in a browser, so the dev (and preview) server does it. It reuses the bot package's client
 * and play loop, which means the engine sees ordinary players making ordinary API calls. This is Node-only code
 * and lives outside src/, so it is never part of the page.
 *
 *   /demo                  four bots, one second between actions
 *   /demo?delay=250        a different pause after each action, in milliseconds (0 to 10000)
 *   /demo?cash=300         a different starting cash, to make a game shorter or longer
 */
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { playGame } from '../../bot/src/bot.ts';
import { Roster } from './roster.ts';

export const DEMO_PLAYERS = 4;
export const DEFAULT_DELAY_MS = 1000;
/** Demo games running at once. Each is a bot polling the engine, so this keeps a stray reload from piling up games. */
export const MAX_DEMO_GAMES = 5;

const PIECE = 'dog';
/** Where the bots' tokens are kept between runs (git-ignored). */
export const DEFAULT_ROSTER_FILE = fileURLToPath(new URL('./bots.json', import.meta.url));

export interface DemoOptions {
  delayMs: number;
  startingCash: number | null;
}

/** Reads ?delay= and ?cash=. Anything that is not a sensible whole number falls back to the default. */
export function parseOptions(query: URLSearchParams): DemoOptions {
  const whole = (key: string, min: number, max: number) => {
    const raw = query.get(key);
    if (raw === null || !/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    return n >= min && n <= max ? n : null;
  };
  return { delayMs: whole('delay', 0, 10_000) ?? DEFAULT_DELAY_MS, startingCash: whole('cash', 1, 1_000_000) };
}

export function createDemoHandler(engineUrl: string, rosterFile: string = DEFAULT_ROSTER_FILE) {
  const roster = new Roster(engineUrl, rosterFile);
  const running = new Set<string>();
  const stop = new AbortController();

  /** Makes a sandbox room, seats one bot from the roster in it (the engine fills the other seats, so the room starts at once), and lets them play. */
  async function startGame(options: DemoOptions): Promise<string> {
    const bots = await roster.lease(1);
    try {
      const game = await bots[0]!.client.createGame({ sandbox: true, maxPlayers: DEMO_PLAYERS, botDelayMs: options.delayMs, ...(options.startingCash ? { startingCash: options.startingCash } : {}) });
      const gameId = game.state.id;
      for (const bot of bots) await bot.client.join(gameId, PIECE);

      running.add(gameId);
      void Promise.allSettled(bots.map((bot) => playGame(bot.client, gameId, bot.playerId, { delayMs: options.delayMs, signal: stop.signal }))).then(() => {
        running.delete(gameId);
        roster.release(bots);
      });
      return gameId;
    } catch (e) {
      roster.release(bots);
      throw e;
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse, next: () => void): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/demo') return next();
    const say = (status: number, text: string) => {
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(text);
    };
    if (running.size >= MAX_DEMO_GAMES) return say(429, `${running.size} demo games are already running. Watch one of them from the list, or wait for one to finish.`);
    try {
      const gameId = await startGame(parseOptions(url.searchParams));
      res.writeHead(302, { location: `/#/game/${gameId}` });
      res.end();
    } catch (e) {
      say(502, `Could not start a demo game: ${e instanceof Error ? e.message : String(e)}\nIs the engine running at ${engineUrl}?`);
    }
  }

  return { handle, stop: () => stop.abort(), running: () => running.size };
}

/** Adds /demo to the dev server and to `vite preview`. */
export function demoGames(engineUrl: string): Plugin {
  const demo = createDemoHandler(engineUrl);
  const use = (server: { middlewares: { use: (fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => void }; httpServer?: { once: (event: string, fn: () => void) => void } | null }) => {
    server.middlewares.use((req, res, next) => void demo.handle(req, res, next));
    server.httpServer?.once('close', demo.stop); // the bots stop with the server
  };
  return { name: 'work-monopoly-demo-games', configureServer: use, configurePreviewServer: use };
}
