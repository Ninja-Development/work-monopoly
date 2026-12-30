import { useEffect, useRef, useState } from 'react';
import { describeEvent } from './describe';
import type { EventRecord, GameState } from './types';

/** How close to the bottom counts as "reading the latest": a few pixels short is still following. */
const NEAR_BOTTOM_PX = 40;

/**
 * The event log. New lines scroll into view only while the reader is already at the bottom. Scroll up to read
 * back and it stays where you put it, with a button to jump to the latest. It scrolls the log box itself and
 * never the page (scrollIntoView would also move the page).
 */
export function EventLog({ events, state }: { events: EventRecord[]; state: GameState }) {
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [behind, setBehind] = useState(false);
  const nameOf = (id: string) => state.players.find((p) => p.id === id)?.name ?? 'Someone';
  const lines = events.flatMap((r) => {
    const text = describeEvent(r.event, nameOf);
    return text ? [{ seq: r.seq, text, type: r.event.type }] : [];
  });

  const toBottom = () => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  useEffect(() => {
    if (following.current) toBottom();
    else setBehind(true);
  }, [lines.length]);

  return (
    <div className="log-wrap">
      <div
        className="log"
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX;
          if (following.current) setBehind(false);
        }}
      >
        {lines.length === 0 && <div className="muted">Waiting for something to happen…</div>}
        {lines.map((l) => (
          <div key={l.seq} className={`log-line t-${l.type}`}>
            {l.text}
          </div>
        ))}
      </div>
      {behind && (
        <button
          className="log-latest"
          onClick={() => {
            following.current = true;
            setBehind(false);
            toBottom();
          }}
        >
          ↓ New events
        </button>
      )}
    </div>
  );
}
