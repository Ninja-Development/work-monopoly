// The local dashboard: static files plus a small JSON API that drives the runner.
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Batch, batchRequestSchema } from '../bot/batch.js';
import { BOARD } from '../bot/board.js';
import { ApiError } from '../bot/client.js';
import type { BotRunner } from '../bot/runner.js';
import { playRequestSchema, settingsSchema } from '../settings.js';
import type { StatsDb } from '../stats/db.js';
import { batches, recentGames, report, totals } from '../stats/report.js';
import type { Store } from '../store.js';

const PUBLIC = new URL('../../public/', import.meta.url);
const FILES: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/styles.css': ['styles.css', 'text/css'],
};
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export function createDashboard(store: Store, runner: BotRunner, stats: StatsDb, { localOnly = true } = {}): Server {
  const batch = new Batch(runner, store, stats);
  const busy = () => runner.running || batch.progress.running;
  const status = () => ({
    batch: batch.progress,
    status: runner.status,
    running: busy(),
    error: runner.error,
    playerId: runner.playerId,
    settings: store.settings,
    game: runner.view,
    log: runner.log,
    history: recentGames(stats),
    totals: totals(stats),
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // There is no login, so refuse other host names (DNS rebinding) while bound to this machine only.
    if (localOnly && !LOOPBACK.test(req.headers.host ?? '')) return send(res, 403, { error: 'Forbidden host' });
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    const route = `${req.method} ${path}`;
    const file = req.method === 'GET' ? FILES[path] : undefined;
    if (file) {
      res.writeHead(200, { 'content-type': `${file[1]}; charset=utf-8`, 'content-security-policy': "default-src 'self'" });
      res.end(await readFile(new URL(file[0], PUBLIC)));
      return;
    }
    // Requiring JSON means another web page cannot drive the bot with a plain cross-site form.
    if (req.method !== 'GET' && !req.headers['content-type']?.startsWith('application/json')) {
      return send(res, 415, { error: 'Send JSON' });
    }
    switch (route) {
      case 'GET /api/status':
        return send(res, 200, status());
      case 'GET /api/board':
        return send(res, 200, BOARD);
      case 'GET /api/stats':
        return send(res, 200, report(stats));
      case 'GET /api/lobby':
        return send(res, 200, await runner.lobby());
      case 'GET /api/leaderboard': {
        const scope = new URL(req.url ?? '/', 'http://localhost').searchParams.get('scope');
        return send(res, 200, await runner.client().leaderboard(scope === 'sandbox' ? 'sandbox' : 'real'));
      }
      case 'PUT /api/settings': {
        const parsed = settingsSchema.safeParse(await readJson(req));
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          return send(res, 400, { error: `${issue?.path.join('.')}: ${issue?.message}` });
        }
        // Settings are chosen before a game and stay fixed through it, including while it is stopped part way.
        // An engine that cannot be reached must not lock them: the address may be what needs fixing.
        const seated = busy() || (await runner.lobby().then((l) => l.activeGameId !== null, () => false));
        if (seated) return send(res, 409, { error: 'Settings are locked until the current game is over or left' });
        store.saveSettings(parsed.data);
        return send(res, 200, status());
      }
      case 'POST /api/play': {
        const request = playRequestSchema.safeParse(await readJson(req));
        if (!request.success) return send(res, 400, { error: 'Choose what to play' });
        if (batch.progress.running) return send(res, 409, { error: 'A comparison is running. Stop it first.' });
        runner.start(request.data);
        return send(res, 200, status());
      }
      case 'GET /api/batches':
        return send(res, 200, batches(stats));
      case 'POST /api/batch': {
        const request = batchRequestSchema.safeParse(await readJson(req));
        if (!request.success) return send(res, 400, { error: 'Give 2 to 5 values, 1 to 500 games and 1 to 3 opponents' });
        await batch.start(request.data);
        return send(res, 200, status());
      }
      case 'POST /api/stop':
        if (batch.progress.running) await batch.stop();
        else await runner.stop();
        return send(res, 200, status());
      case 'POST /api/leave':
        if (batch.progress.running) return send(res, 409, { error: 'A comparison is running. Stop it first.' });
        return send(res, 200, await runner.askToLeave());
      case 'POST /api/leave/confirm': {
        const body = (await readJson(req)) as { confirmationCode?: unknown };
        await runner.confirmLeave(String(body.confirmationCode ?? ''));
        return send(res, 200, status());
      }
      default:
        return send(res, 404, { error: 'Not found' });
    }
  }

  return createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      send(res, error instanceof ApiError ? error.status : 502, { error: message });
    });
  });
}

function send(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 10_000) throw new ApiError(413, 'TOO_LARGE', 'Request too large');
  }
  try {
    return JSON.parse(text || '{}');
  } catch {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid JSON');
  }
}
