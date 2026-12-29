import { useEffect, useRef } from 'react';
import { describeEvent } from './describe';
import type { EventRecord, GameState } from './types';

export function EventLog({ events, state }: { events: EventRecord[]; state: GameState }) {
  const end = useRef<HTMLDivElement>(null);
  const nameOf = (id: string) => state.players.find((p) => p.id === id)?.name ?? 'Someone';
  const lines = events.flatMap((r) => {
    const text = describeEvent(r.event, nameOf);
    return text ? [{ seq: r.seq, text, type: r.event.type }] : [];
  });
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [lines.length]);
  return (
    <div className="log">
      {lines.length === 0 && <div className="muted">Waiting for something to happen…</div>}
      {lines.map((l) => (
        <div key={l.seq} className={`log-line t-${l.type}`}>
          {l.text}
        </div>
      ))}
      <div ref={end} />
    </div>
  );
}
