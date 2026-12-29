import { useEffect, useRef, useState } from 'react';
import { pathBetween } from './walk';
import type { Player } from './types';

const STEP_MS = 130;

/**
 * Where each token is drawn. The state says where a player is; this walks the token there one space at a time
 * (a jump for Go To Jail and cards), so a roll is seen as movement instead of a token that just appears.
 */
export function useWalkers(players: readonly Player[]): Record<string, number> {
  const [shown, setShown] = useState<Record<string, number>>({});
  const queues = useRef<Record<string, number[]>>({});
  const target = useRef<Record<string, number>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const arrivals: Record<string, number> = {};
    for (const p of players) {
      const from = target.current[p.id];
      if (from === undefined) {
        // Seen for the first time: it appears where it is, without a walk.
        arrivals[p.id] = p.position;
        queues.current[p.id] = [];
      } else if (from !== p.position) {
        queues.current[p.id] = [...(queues.current[p.id] ?? []), ...pathBetween(from, p.position)];
      }
      target.current[p.id] = p.position;
    }
    if (Object.keys(arrivals).length > 0) setShown((old) => ({ ...arrivals, ...old }));

    const pending = () => Object.values(queues.current).some((q) => q.length > 0);
    const tick = () => {
      timer.current = null;
      const stepped: Record<string, number> = {};
      for (const [id, q] of Object.entries(queues.current)) {
        const step = q.shift();
        if (step !== undefined) stepped[id] = step;
      }
      setShown((old) => ({ ...old, ...stepped }));
      if (pending()) timer.current = setTimeout(tick, STEP_MS);
    };
    if (!timer.current && pending()) timer.current = setTimeout(tick, STEP_MS);
  }, [players]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );

  return shown;
}
