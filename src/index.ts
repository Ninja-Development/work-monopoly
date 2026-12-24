import { buildApp } from './api/server.js';
import { InMemoryGameRepository } from './store/gameRepository.js';
import { rateLimitsFromEnv, trustProxyFromEnv } from './api/rateLimit.js';
import { retentionFromEnv } from './store/retention.js';
import { tokenTtlFromEnv } from './store/tokens.js';
import { SqliteGameRepository } from './store/sqliteGameRepository.js';

const port = Number(process.env.PORT ?? 3000);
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
});

const shutdown = () => void app.close().then(() => process.exit(0));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

app.listen({ port, host: '0.0.0.0' }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
