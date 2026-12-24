/**
 * How long the server keeps things nobody is using. All durations are in milliseconds; 0 turns that
 * rule off. "Idle" means the game has not changed since: every action, timer and join is a change.
 */
export interface RetentionPolicy {
  /** A finished game's event feed is deleted this long after it finished. The game itself stays. */
  finishedEventsMs: number;
  /** A finished game is deleted completely (state, events, roster) this long after it finished. */
  finishedGameMs: number;
  /** A room that has sat idle in the lobby is deleted. Anyone seated in it is freed to join another game. */
  idleLobbyMs: number;
  /** A started game that nobody has acted in is deleted. Only matters with the turn clocks switched off. */
  idleGameMs: number;
  /**
   * A player whose token expired this long ago, and who holds no seat in any game, is deleted, which
   * frees their name. Only players with an expiry can be removed, so this does nothing while tokens never expire.
   */
  expiredPlayerMs: number;
}

/** What a sweep removed. */
export interface SweepResult {
  /** Events deleted from finished games that are being kept. */
  eventsPruned: number;
  /** Games deleted, by why. */
  finished: string[];
  lobbies: string[];
  idle: string[];
  /** Registered players deleted because their token expired and they have no seat anywhere. */
  players: string[];
}

export const EMPTY_SWEEP: SweepResult = { eventsPruned: 0, finished: [], lobbies: [], idle: [], players: [] };

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const DEFAULT_RETENTION: RetentionPolicy = {
  finishedEventsMs: 7 * DAY,
  finishedGameMs: 30 * DAY,
  idleLobbyMs: 24 * HOUR,
  idleGameMs: 7 * DAY,
  expiredPlayerMs: 7 * DAY,
};

/** How often the server sweeps. */
export const SWEEP_INTERVAL_MS = HOUR;

/** Reads the policy from environment variables (whole numbers; 0 = off), falling back to the defaults. */
export function retentionFromEnv(env: Record<string, string | undefined> = process.env): RetentionPolicy {
  const read = (name: string, unitMs: number, fallback: number): number => {
    const raw = env[name];
    if (raw === undefined || raw === '') return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number of ${unitMs === DAY ? 'days' : 'hours'} (0 = never), got "${raw}"`);
    return n * unitMs;
  };
  return {
    finishedEventsMs: read('RETAIN_FINISHED_EVENTS_DAYS', DAY, DEFAULT_RETENTION.finishedEventsMs),
    finishedGameMs: read('RETAIN_FINISHED_GAMES_DAYS', DAY, DEFAULT_RETENTION.finishedGameMs),
    idleLobbyMs: read('ABANDON_IDLE_LOBBY_HOURS', HOUR, DEFAULT_RETENTION.idleLobbyMs),
    idleGameMs: read('ABANDON_IDLE_GAME_DAYS', DAY, DEFAULT_RETENTION.idleGameMs),
    expiredPlayerMs: read('DELETE_EXPIRED_PLAYERS_DAYS', DAY, DEFAULT_RETENTION.expiredPlayerMs),
  };
}
