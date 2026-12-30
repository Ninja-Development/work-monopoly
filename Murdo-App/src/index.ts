import { fileURLToPath } from 'node:url';
import { BotRunner } from './bot/runner.js';
import { StatsDb } from './stats/db.js';
import { Store } from './store.js';
import { createDashboard } from './web/server.js';

const port = Number(process.env.UI_PORT ?? 4000);
const host = process.env.UI_HOST ?? '127.0.0.1';
const store = new Store(process.env.STATE_FILE ?? fileURLToPath(new URL('../data/state.json', import.meta.url)));
const stats = new StatsDb(process.env.STATS_DB ?? fileURLToPath(new URL('../data/stats.db', import.meta.url)));
const runner = new BotRunner(store, stats);
const server = createDashboard(store, runner, stats, { localOnly: host === '127.0.0.1' || host === 'localhost' });

server.listen(port, host, () => {
  console.log(`Dashboard: http://localhost:${port}`);
  // Register now so the name is taken and the rooms can be listed; no game is started until asked for.
  runner.lobby().catch((error: unknown) => console.warn(`Not signed in yet: ${error instanceof Error ? error.message : error}`));
});

// Finish the record of games that went on after the bot stopped playing them.
setInterval(() => void runner.sync().catch((error: unknown) => console.warn('Could not update statistics:', error)), 30_000);

// Stopping does not leave the game: the next run picks it up again with the saved token.
const shutdown = () => void runner.stop().finally(() => {
  stats.close();
  process.exit(0);
});
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
