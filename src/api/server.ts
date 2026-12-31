import Fastify from 'fastify';
import { systemRandom, type RandomSource } from '../engine/index.js';
import { InMemoryGameRepository, type GameMode, type GameRepository } from '../store/gameRepository.js';
import { GameService, type Scheduler } from '../store/gameService.js';
import type { RetentionPolicy } from '../store/retention.js';
import { buildOpenApiDocument } from './openapi.js';
import { registerErrorHandler, sendClientError, sendUnexpected } from './errors.js';
import { registerGameRoutes } from './routes/games.js';
import { RateLimiter, type RateLimits } from './rateLimit.js';
import { AdminSessions, DEFAULT_ADMIN_PASSWORD } from './adminAuth.js';
import { registerAdminRoutes } from './routes/admin.js';

export interface AppDeps {
  repo?: GameRepository;
  random?: RandomSource;
  logger?: boolean;
  /** Clock for confirmation expiry; tests inject one. */
  now?: () => number;
  /** Runs room countdown timers; tests inject one to control time. */
  schedule?: Scheduler;
  /** Delete old games and events by this policy (on startup, then hourly). Omit to keep everything. */
  retention?: RetentionPolicy;
  /** Request limits. Omit to allow any rate (tests, trusted networks). */
  rateLimits?: RateLimits;
  /** Tokens stop working this long after last use (ms). Omit or 0 for tokens that never expire. */
  tokenTtlMs?: number;
  /** Read the client address from X-Forwarded-For. Only behind a proxy you control: the rate limits key on that address. */
  trustProxy?: boolean;
  /** What the organiser's dashboard asks for. Defaults to the documented local-run password; set your own for anything shared. */
  adminPassword?: string;
  /** Called by the dashboard's restart button, after the response is sent. It should shut down and exit so a supervisor restarts the server. */
  onRestart?: () => void;
  /** Which games may be started until the organiser chooses on the dashboard. Omit to allow both. */
  gameMode?: GameMode;
}

export function buildApp(deps: AppDeps = {}) {
  const app = Fastify({
    logger: deps.logger ?? false,
    trustProxy: deps.trustProxy ?? false,
    // Bad URLs are refused by the router, before the error handler: give them the same shape.
    frameworkErrors: (err, _req, reply) => {
      if (!sendClientError(err, reply)) void sendUnexpected(reply);
    },
  });
  const svc = new GameService(deps.repo ?? new InMemoryGameRepository(), deps.random ?? systemRandom, deps.now, deps.schedule, deps.retention ?? null, (r) =>
    app.log.info({ eventsPruned: r.eventsPruned, finishedGames: r.finished.length, idleLobbies: r.lobbies.length, idleGames: r.idle.length, expiredPlayers: r.players.length }, 'retention sweep'),
    deps.tokenTtlMs ?? 0,
    deps.gameMode ?? null,
  );
  const limiter = new RateLimiter(deps.rateLimits ?? { registerPerHour: 0, requestsPerMinute: 0, authFailuresPerMinute: 0 }, deps.now);
  // Re-arm the countdown of every waiting room, so a restart cannot strand one.
  app.addHook('onReady', async () => svc.recover());
  app.addHook('onClose', async () => svc.stop());
  if (deps.repo?.close) app.addHook('onClose', async () => deps.repo!.close!());
  registerErrorHandler(app);
  app.get('/health', async () => ({ status: 'ok' }));
  const spec = buildOpenApiDocument();
  app.get('/api/v1/openapi.json', async () => spec);
  registerGameRoutes(app, svc, limiter);
  const now = deps.now ?? Date.now;
  registerAdminRoutes(app, svc, limiter, new AdminSessions(deps.adminPassword ?? DEFAULT_ADMIN_PASSWORD, now), { restart: deps.onRestart, startedAt: now(), now });
  return app;
}
