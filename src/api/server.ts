import Fastify from 'fastify';
import { systemRandom, type RandomSource } from '../engine/index.js';
import { InMemoryGameRepository, type GameRepository } from '../store/gameRepository.js';
import { GameService, type Scheduler } from '../store/gameService.js';
import { buildOpenApiDocument } from './openapi.js';
import { registerErrorHandler } from './errors.js';
import { registerGameRoutes } from './routes/games.js';

export interface AppDeps {
  repo?: GameRepository;
  random?: RandomSource;
  logger?: boolean;
  /** Clock for confirmation expiry; tests inject one. */
  now?: () => number;
  /** Runs room countdown timers; tests inject one to control time. */
  schedule?: Scheduler;
}

export function buildApp(deps: AppDeps = {}) {
  const app = Fastify({ logger: deps.logger ?? false });
  const svc = new GameService(deps.repo ?? new InMemoryGameRepository(), deps.random ?? systemRandom, deps.now, deps.schedule);
  // Re-arm the countdown of every waiting room, so a restart cannot strand one.
  app.addHook('onReady', async () => svc.recover());
  if (deps.repo?.close) app.addHook('onClose', async () => deps.repo!.close!());
  registerErrorHandler(app);
  app.get('/health', async () => ({ status: 'ok' }));
  const spec = buildOpenApiDocument();
  app.get('/api/v1/openapi.json', async () => spec);
  registerGameRoutes(app, svc);
  return app;
}
