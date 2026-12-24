const DAY = 24 * 3_600_000;

/** A token expires this long after it was last used (milliseconds). 0 = tokens never expire. */
export const DEFAULT_TOKEN_TTL_MS = 30 * DAY;

/** Reads TOKEN_TTL_DAYS (a whole number of days; 0 = never expire), falling back to 30 days. */
export function tokenTtlFromEnv(env: Record<string, string | undefined> = process.env): number {
  const raw = env.TOKEN_TTL_DAYS;
  if (raw === undefined || raw === '') return DEFAULT_TOKEN_TTL_MS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`TOKEN_TTL_DAYS must be a whole number of days (0 = never), got "${raw}"`);
  return n * DAY;
}
