import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import type { EventRecord, GameState } from './types';

export interface Watched {
  state: GameState | null;
  /** Oldest first. Includes a short backlog from before the page opened. */
  events: EventRecord[];
  /** Events with a number above this happened while the page was watching (the rest are backlog). */
  liveAfter: number;
  error: ApiError | null;
}

const BACKLOG = 60;
const KEEP = 400;

/**
 * Follows one game: loads its state, then long-polls the event feed and reloads the state after each batch.
 * It only reads, so any registered identity can watch any game.
 */
export function useGame(gameId: string, token: string): Watched {
  const [state, setState] = useState<GameState | null>(null);
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [liveAfter, setLiveAfter] = useState(Number.MAX_SAFE_INTEGER);
  const [error, setError] = useState<ApiError | null>(null);
  const seen = useRef(0);

  useEffect(() => {
    const stop = new AbortController();
    setState(null);
    setEvents([]);
    setError(null);
    setLiveAfter(Number.MAX_SAFE_INTEGER);
    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

    (async () => {
      let cursor = 0;
      let first = true;
      while (!stop.signal.aborted) {
        try {
          if (first) {
            const view = await api.game(token, gameId);
            if (stop.signal.aborted) return;
            setState(view.state);
            cursor = Math.max(0, view.state.eventSeq - BACKLOG);
            seen.current = view.state.eventSeq;
            setLiveAfter(view.state.eventSeq);
            first = false;
            setError(null);
          }
          const feed = await api.events(token, gameId, cursor, 20, stop.signal);
          if (stop.signal.aborted) return;
          setError(null);
          if (feed.events.length > 0) {
            cursor = feed.events[feed.events.length - 1]!.seq;
            setEvents((old) => [...old, ...feed.events].slice(-KEEP));
            const view = await api.game(token, gameId);
            if (stop.signal.aborted) return;
            setState(view.state);
          } else {
            cursor = Math.max(cursor, feed.lastSeq);
          }
          // A finished game has nothing more to say; stop polling it.
          if (feed.events.some((r) => r.event.type === 'game_over')) return;
        } catch (e) {
          if (stop.signal.aborted) return;
          const err = e instanceof ApiError ? e : new ApiError(0, 'ERROR', e instanceof Error ? e.message : String(e));
          setError(err);
          if (err.status === 404 || err.status === 401) return; // retrying won't help
          await sleep(2000);
        }
      }
    })();
    return () => stop.abort();
  }, [gameId, token]);

  return { state, events, liveAfter, error };
}
