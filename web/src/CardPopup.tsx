import { useEffect, useState } from 'react';
import type { EventRecord } from './types';

interface Card {
  seq: number;
  deck: string;
  text: string;
  playerId: string;
}

/** The most recent card drawn while watching, shown for a few seconds. Backlog from before the page opened is not replayed. */
export function CardPopup({ events, liveAfter, nameOf }: { events: EventRecord[]; liveAfter: number; nameOf: (id: string) => string }) {
  const latest = [...events].reverse().find((r) => r.event.type === 'card_drawn' && r.seq > liveAfter);
  const [hidden, setHidden] = useState(0);
  useEffect(() => {
    if (!latest) return;
    const t = setTimeout(() => setHidden(latest.seq), 7000);
    return () => clearTimeout(t);
  }, [latest?.seq]);
  if (!latest || hidden === latest.seq) return null;
  const card: Card = { seq: latest.seq, deck: String(latest.event.deck), text: String(latest.event.text), playerId: String(latest.event.playerId) };
  return (
    <div className={`card ${card.deck}`} key={card.seq}>
      <div className="card-deck">{card.deck === 'chance' ? 'CHANCE' : 'COMMUNITY CHEST'}</div>
      <div className="card-text">{card.text}</div>
      <div className="card-who">drawn by {nameOf(card.playerId)}</div>
    </div>
  );
}
