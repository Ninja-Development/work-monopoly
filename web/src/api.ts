import type { EventFeed, GameSummary, GameView, Leaderboard, Registration } from './types';

/** An error the engine reported, in its `{ error: { code, message } }` shape (or a network failure). */
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const BASE = '/api/v1';

export async function call<T>(path: string, token: string | null, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method: init.method ?? 'GET',
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.body ? { 'content-type': 'application/json' } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: init.signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK', 'Cannot reach the engine. Is it running?');
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // A proxy's "bad gateway" page is not JSON; report the status instead of a parse error.
    if (res.ok) throw new ApiError(res.status, 'BAD_RESPONSE', 'The engine sent something that is not JSON');
  }
  if (!res.ok) {
    const err = (json as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'ERROR', err?.message ?? `The engine answered ${res.status}`);
  }
  return json as T;
}

export const api = {
  /** Watching needs a registered identity, like everything else: the page registers one under the name given. */
  register: (name: string) => call<Registration>('/register', null, { method: 'POST', body: { name } }),
  /** Games being played right now, oldest first. */
  liveGames: (token: string, signal?: AbortSignal) => call<{ games: GameSummary[]; total: number }>('/games', token, signal ? { signal } : {}),
  /** A page of the all-time standings, best first. */
  leaderboard: (token: string, scope: 'real' | 'sandbox', limit: number, offset: number, signal?: AbortSignal) =>
    call<Leaderboard>(`/leaderboard?scope=${scope}&limit=${limit}&offset=${offset}`, token, signal ? { signal } : {}),
  game: (token: string, id: string) => call<GameView>(`/games/${encodeURIComponent(id)}`, token),
  /** Events after `after`, waiting up to `waitSeconds` for new ones. */
  events: (token: string, id: string, after: number, waitSeconds: number, signal: AbortSignal) =>
    call<EventFeed>(`/games/${encodeURIComponent(id)}/events?after=${after}&limit=200&waitSeconds=${waitSeconds}`, token, { signal }),
};
