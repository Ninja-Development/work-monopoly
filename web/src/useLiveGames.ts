import { useEffect, useState } from 'react';
import { api, ApiError } from './api';
import type { GameSummary } from './types';

const POLL_MS = 4000;

export interface LiveGames {
  games: GameSummary[];
  total: number;
  /** False until the first answer arrives, so "no games" is not shown while still asking. */
  loaded: boolean;
  error: ApiError | null;
}

/** The games being played right now, refreshed every few seconds. A failed refresh keeps the last list. */
export function useLiveGames(token: string, onUnauthorized: () => void): LiveGames {
  const [state, setState] = useState<LiveGames>({ games: [], total: 0, loaded: false, error: null });

  useEffect(() => {
    const stop = new AbortController();
    (async () => {
      while (!stop.signal.aborted) {
        try {
          const { games, total } = await api.liveGames(token, stop.signal);
          if (stop.signal.aborted) return;
          setState({ games, total, loaded: true, error: null });
        } catch (e) {
          if (stop.signal.aborted) return;
          const err = e instanceof ApiError ? e : new ApiError(0, 'ERROR', String(e));
          if (err.status === 401) return onUnauthorized(); // the token expired: the page registers again
          setState((old) => ({ ...old, error: err }));
        }
        await new Promise<void>((r) => {
          const t = setTimeout(r, POLL_MS);
          stop.signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
        });
      }
    })();
    return () => stop.abort();
  }, [token, onUnauthorized]);

  return state;
}
