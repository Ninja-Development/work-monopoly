import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { EngineError } from '../engine/index.js';

/** The password the organiser's dashboard asks for unless ADMIN_PASSWORD says otherwise. Change it for anything but a local run. */
export const DEFAULT_ADMIN_PASSWORD = 'monopoly';
export const ADMIN_SESSION_MS = 8 * 60 * 60 * 1000;

const digest = (s: string) => createHash('sha256').update(s).digest();

/**
 * Organiser logins. The password is exchanged for a random token that lasts eight hours (kept in memory, so a
 * server restart logs everyone out). The token is not a player token: it opens only the admin endpoints,
 * and a player token opens none of them.
 */
export class AdminSessions {
  private sessions = new Map<string, number>(); // token -> expiry

  constructor(private password: string, private now: () => number = Date.now) {}

  /** A new token for the right password, null for a wrong one. Compared in constant time. */
  login(attempt: string): { token: string; expiresAt: number } | null {
    if (!timingSafeEqual(digest(attempt), digest(this.password))) return null;
    this.prune();
    const token = randomUUID();
    const expiresAt = this.now() + ADMIN_SESSION_MS;
    this.sessions.set(token, expiresAt);
    return { token, expiresAt };
  }

  /** Throws NOT_ADMIN unless the token is a live admin session. */
  require(token: string | undefined): void {
    const expiresAt = token ? this.sessions.get(token) : undefined;
    if (expiresAt === undefined || expiresAt <= this.now()) {
      if (token) this.sessions.delete(token);
      throw new EngineError('NOT_ADMIN', 'Log in as the organiser first (POST /api/v1/admin/login) and send the admin token as "Authorization: Bearer <token>"');
    }
  }

  logout(token: string | undefined): void {
    if (token) this.sessions.delete(token);
  }

  private prune() {
    const now = this.now();
    for (const [t, exp] of this.sessions) if (exp <= now) this.sessions.delete(t);
  }
}
