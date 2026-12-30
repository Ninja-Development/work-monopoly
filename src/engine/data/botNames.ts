/** Names for the engine's built-in bots, which fill the empty seats of a sandbox room. */
export const BOT_NAMES = ['Ada', 'Bo', 'Cy', 'Dee', 'Eli', 'Fay', 'Gus', 'Hope', 'Ira', 'Jo'] as const;

/** The pieces bots take, in order, skipping any a human already chose. */
export const BOT_PIECES = ['car', 'hat', 'boot', 'ship', 'thimble', 'iron', 'wheelbarrow', 'dog'] as const;

/**
 * A bot's player id. It is stable for a bot name, so a bot's sandbox results add up on the sandbox leaderboard,
 * and it can never clash with a registered player's id (those are GUIDs).
 */
export const botId = (name: string): string => `bot:${name.toLowerCase()}`;
