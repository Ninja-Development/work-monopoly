import type { FastifyReply } from 'fastify';
import { EngineError } from '../engine/index.js';

/** How many requests each kind of caller may make per window. 0 turns that limit off. */
export interface RateLimits {
  /** Registrations per client address per hour. Each one creates a stored player, so this is the strict one. */
  registerPerHour: number;
  /** Requests per registered player per minute, across every endpoint. */
  requestsPerMinute: number;
  /** Rejected credentials per client address per minute. Past it the address is refused outright, so tokens cannot be guessed. */
  authFailuresPerMinute: number;
}

export const DEFAULT_RATE_LIMITS: RateLimits = { registerPerHour: 10, requestsPerMinute: 300, authFailuresPerMinute: 30 };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Reads the limits from environment variables (whole numbers; 0 = off), falling back to the defaults. */
export function rateLimitsFromEnv(env: Record<string, string | undefined> = process.env): RateLimits {
  const read = (name: string, fallback: number) => {
    const raw = env[name];
    if (raw === undefined || raw === '') return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number (0 = no limit), got "${raw}"`);
    return n;
  };
  return {
    registerPerHour: read('RATE_LIMIT_REGISTER_PER_HOUR', DEFAULT_RATE_LIMITS.registerPerHour),
    requestsPerMinute: read('RATE_LIMIT_REQUESTS_PER_MINUTE', DEFAULT_RATE_LIMITS.requestsPerMinute),
    authFailuresPerMinute: read('RATE_LIMIT_AUTH_FAILURES_PER_MINUTE', DEFAULT_RATE_LIMITS.authFailuresPerMinute),
  };
}

/** Whether to believe X-Forwarded-For. Only switch it on behind a proxy you control, or callers can fake their address. */
export function trustProxyFromEnv(env: Record<string, string | undefined> = process.env): boolean {
  const raw = env.TRUST_PROXY;
  if (raw === undefined || raw === '' || raw === 'false') return false;
  if (raw === 'true') return true;
  throw new Error(`TRUST_PROXY must be "true" or "false", got "${raw}"`);
}

type Kind = keyof RateLimits;
const WINDOW: Record<Kind, number> = { registerPerHour: HOUR, requestsPerMinute: MINUTE, authFailuresPerMinute: MINUTE };

/**
 * Fixed-window counters, kept in memory (like the game locks and timers, they belong to one process).
 * A window opens with a caller's first request and closes a full window later.
 */
export class RateLimiter {
  private windows = new Map<string, { count: number; resetsAt: number }>();
  private nextPrune = 0;

  constructor(private limits: RateLimits, private now: () => number = Date.now) {}

  /**
   * Counts one request against `kind` for `key` and refuses it with RATE_LIMITED (429) if the caller is over.
   * `count: false` only checks, which is how a locked-out address is refused before its credential is looked at.
   * Sets the RateLimit-* headers on the reply, and Retry-After when refusing.
   */
  guard(reply: FastifyReply, kind: Kind, key: string, { count = true }: { count?: boolean } = {}): void {
    const limit = this.limits[kind];
    if (limit <= 0) return;
    const now = this.now();
    this.prune(now);
    const id = `${kind}|${key}`;
    let w = this.windows.get(id);
    if (!w || w.resetsAt <= now) {
      w = { count: 0, resetsAt: now + WINDOW[kind] };
      this.windows.set(id, w);
    }
    const refused = count ? w.count + 1 > limit : w.count >= limit;
    if (count && !refused) w.count += 1;
    const resetSeconds = Math.max(1, Math.ceil((w.resetsAt - now) / 1000));
    reply.header('RateLimit-Limit', limit);
    reply.header('RateLimit-Remaining', Math.max(0, limit - w.count));
    reply.header('RateLimit-Reset', resetSeconds);
    if (refused) {
      reply.header('Retry-After', resetSeconds);
      throw new EngineError('RATE_LIMITED', MESSAGE[kind](resetSeconds));
    }
  }

  /** Forgets windows that have closed, so the table does not grow with every address ever seen. */
  private prune(now: number) {
    if (now < this.nextPrune) return;
    this.nextPrune = now + MINUTE;
    for (const [id, w] of this.windows) if (w.resetsAt <= now) this.windows.delete(id);
  }
}

const MESSAGE: Record<Kind, (seconds: number) => string> = {
  registerPerHour: (s) => `Too many registrations from this address. Try again in ${s} seconds`,
  requestsPerMinute: (s) => `You are sending requests too fast. Try again in ${s} seconds`,
  authFailuresPerMinute: (s) => `Too many rejected credentials from this address. Try again in ${s} seconds`,
};
