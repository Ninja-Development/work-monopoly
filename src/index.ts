import { buildApp } from './api/server.js';
import { InMemoryGameRepository } from './store/gameRepository.js';
import { retentionFromEnv } from './store/retention.js';
import { SqliteGameRepository } from './store/sqliteGameRepository.js';

const port = Number(process.env.PORT ?? 3000);
// Games survive restarts by default. STORAGE=memory is for throwaway runs; DATABASE_PATH moves the file.
const repo =
  process.env.STORAGE === 'memory' ? new InMemoryGameRepository() : new SqliteGameRepository(process.env.DATABASE_PATH ?? 'data/monopoly.db');
// Old games and events are cleaned up by default; see the README for the environment variables.
const app = buildApp({ logger: true, repo, retention: retentionFromEnv() });

const shutdown = () => void app.close().then(() => process.exit(0));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

app.listen({ port, host: '0.0.0.0' }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
