import { useEffect, useState } from 'react';
import { BOARD } from './boardData';
import { GROUP_COLORS, seatColor } from './colors';
import type { GameState } from './types';

/** The auction in progress: what is for sale, the high bid, and whose turn it is to bid (with the clock, if there is one). */
export function AuctionPanel({ state }: { state: GameState }) {
  const a = state.auction;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!a?.turnEndsAt) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [a?.turnEndsAt]);
  if (!a) return null;
  const seat = (id: string | null) => state.players.findIndex((p) => p.id === id);
  const name = (id: string | null) => state.players.find((p) => p.id === id)?.name ?? '—';
  const space = a.spaceIndex === null ? null : BOARD[a.spaceIndex];
  const left = a.turnEndsAt ? Math.max(0, Math.ceil((a.turnEndsAt - now) / 1000)) : null;
  return (
    <div className="auction">
      <div className="auction-title">Auction</div>
      <div className="auction-lot" style={space?.kind === 'street' ? { borderTopColor: GROUP_COLORS[space.group] } : undefined}>
        {space ? space.name : `A ${a.kind}`}
        {space && 'price' in space && <small> list ${space.price}</small>}
      </div>
      <div className="auction-bid">
        {a.highBidderId ? (
          <>
            <b>${a.highBid}</b> <span style={{ color: seatColor(seat(a.highBidderId)) }}>{name(a.highBidderId)}</span>
          </>
        ) : (
          'No bids yet'
        )}
      </div>
      <div className="auction-bidders">
        {a.bidderOrder.map((id) => (
          <span key={id} className={`bidder ${a.passed.includes(id) ? 'passed' : ''} ${id === a.currentBidderId ? 'now' : ''}`} style={{ borderColor: seatColor(seat(id)) }}>
            {name(id)}
          </span>
        ))}
      </div>
      <div className="auction-turn">
        {name(a.currentBidderId)} to bid{left !== null && <span className="clock"> · {left}s</span>}
      </div>
    </div>
  );
}
