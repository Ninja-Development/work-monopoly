import { runBot } from './bot.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const log = (message: string) => console.log(`${new Date().toISOString()} [${config.name}] ${message}`);

// Ctrl+C stops the bot where it is. It does not leave the game: run it again to carry on.
const stop = new AbortController();
const halt = () => {
  stop.abort();
  setTimeout(() => process.exit(130), 500).unref(); // a waiting long-poll would otherwise delay this by up to 25 s
};
process.on('SIGINT', halt);
process.on('SIGTERM', halt);

await runBot(config, log, stop.signal).catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
process.exit(); // an unfinished long-poll must not keep the process alive after stopping
