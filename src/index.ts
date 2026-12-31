import { buildApp } from './api/server.js';
import { InMemoryGameRepository } from './store/gameRepository.js';
import { rateLimitsFromEnv, trustProxyFromEnv } from './api/rateLimit.js';
import { retentionFromEnv } from './store/retention.js';
import { tokenTtlFromEnv } from './store/tokens.js';
import { SqliteGameRepository } from './store/sqliteGameRepository.js';
import { DEFAULT_ADMIN_PASSWORD } from './api/adminAuth.js';

/** The exit code that means "restart me": scripts/supervise.mjs starts the server again on it. */
const RESTART_EXIT_CODE = 75;

const port = Number(process.env.PORT ?? 3000);
const gameMode = process.env.GAME_MODE ?? 'sandbox';
if (gameMode !== 'sandbox' && gameMode !== 'tournament' && gameMode !== 'any') throw new Error('GAME_MODE must be sandbox, tournament or any');
// Games survive restarts by default. STORAGE=memory is for throwaway runs; DATABASE_PATH moves the file.
const repo =
  process.env.STORAGE === 'memory' ? new InMemoryGameRepository() : new SqliteGameRepository(process.env.DATABASE_PATH ?? 'data/monopoly.db');
// Old games, idle tokens and request floods are handled by default; see the README for the environment variables.
const app = buildApp({
  logger: true,
  repo,
  retention: retentionFromEnv(),
  rateLimits: rateLimitsFromEnv(),
  tokenTtlMs: tokenTtlFromEnv(),
  trustProxy: trustProxyFromEnv(),
  // Sandbox games only until the organiser switches on the dashboard; see the README.
  gameMode: gameMode === 'any' ? undefined : gameMode,
  adminPassword: process.env.ADMIN_PASSWORD ?? DEFAULT_ADMIN_PASSWORD,
  // The dashboard's restart button: finish in-flight requests, close the database, then exit for the supervisor.
  // Only offered under scripts/supervise.mjs (which sets SUPERVISED=1): otherwise nothing would start the server again.
  // Under pm2, systemd or Docker, set SUPERVISED=1 yourself.
  onRestart: process.env.SUPERVISED !== '1' ? undefined : () => {
    app.log.info('restart requested from the admin dashboard');
    void app.close().then(() => process.exit(RESTART_EXIT_CODE));
  },
});
if (!process.env.ADMIN_PASSWORD) app.log.warn('ADMIN_PASSWORD is not set: the organiser dashboard uses the default password. Set ADMIN_PASSWORD for anything but a local run.');

const shutdown = () => void app.close().then(() => process.exit(0));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

app.listen({ port, host: '0.0.0.0' }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
