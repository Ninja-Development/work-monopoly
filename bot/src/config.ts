/** Everything the bot is told from outside, from environment variables. */
export interface BotConfig {
  /** The engine's address, without a trailing slash. */
  baseUrl: string;
  /** The name to register under. Names are unique, so each running bot needs its own. */
  name: string;
  /** The board piece to play as. */
  piece: string;
  /** Join this game instead of quick-joining a room. */
  gameId: string | null;
  /** Pause after each move, in milliseconds. Keeps the bot well under the engine's request limits. */
  delayMs: number;
  /** Where the bot keeps its token between runs. */
  stateFile: string;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): BotConfig {
  const baseUrl = (env.ENGINE_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(baseUrl)) throw new Error(`ENGINE_URL must start with http:// or https://, got "${baseUrl}"`);
  const delay = env.BOT_DELAY_MS === undefined || env.BOT_DELAY_MS === '' ? 250 : Number(env.BOT_DELAY_MS);
  if (!Number.isInteger(delay) || delay < 0) throw new Error(`BOT_DELAY_MS must be a whole number of milliseconds, got "${env.BOT_DELAY_MS}"`);
  const name = (env.BOT_NAME ?? 'Bot').trim();
  if (!name) throw new Error('BOT_NAME must not be empty');
  return {
    baseUrl,
    name,
    piece: env.BOT_PIECE?.trim() || 'dog',
    gameId: env.GAME_ID?.trim() || null,
    delayMs: delay,
    stateFile: env.BOT_STATE_FILE?.trim() || '.bot-state.json',
  };
}
