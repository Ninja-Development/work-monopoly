/**
 * A testing aid: GET /demo creates a game, fills it with four bots, and redirects to it so the game can be watched.
 *
 * Bots cannot run in a browser, so the dev (and preview) server does it. It reuses the bot package's client
 * and play loop, which means the engine sees ordinary players making ordinary API calls. This is Node-only code
 * and lives outside src/, so it is never part of the page.
 *
 *   /demo                  four bots, one second between actions
 *   /demo?delay=250        a different pause after each action, in milliseconds (0 to 10000)
 *   /demo?cash=300         a different starting cash, to make a game shorter or longer
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { playGame } from '../../bot/src/bot.ts';
import { EngineClient } from '../../bot/src/client.ts';

export const DEMO_PLAYERS = 4;
export const DEFAULT_DELAY_MS = 1000;
/** Demo games running at once. Each is four bots polling the engine, so this keeps a stray reload from piling up games. */
export const MAX_DEMO_GAMES = 5;

const PIECES = ['dog', 'car', 'hat', 'boot'];
const NAMES = ['Ada', 'Bo', 'Cy', 'Dee'];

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

export function createDemoHandler(engineUrl: string) {
  const running = new Set<string>();
  const stop = new AbortController();

  /** Registers four bots, seats them in a new game (a full room starts at once), and lets them play. */
  async function startGame(options: DemoOptions): Promise<string> {
    const tag = Math.random().toString(36).slice(2, 6);
    const clients = NAMES.slice(0, DEMO_PLAYERS).map(() => new EngineClient(engineUrl));
    const ids: string[] = [];
    for (const [i, client] of clients.entries()) ids.push((await client.register(`${NAMES[i]} (demo ${tag})`)).playerId);
    const game = await clients[0]!.createGame({ maxPlayers: DEMO_PLAYERS, ...(options.startingCash ? { startingCash: options.startingCash } : {}) });
    const gameId = game.state.id;
    for (const [i, client] of clients.entries()) await client.join(gameId, PIECES[i]!);

    running.add(gameId);
    void Promise.allSettled(clients.map((client, i) => playGame(client, gameId, ids[i]!, { delayMs: options.delayMs, signal: stop.signal }))).then(() => running.delete(gameId));
    return gameId;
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
