import type { CSSProperties, ReactNode } from 'react';
import { BOARD } from './boardData';
import { GROUP_COLORS, pieceGlyph, seatColor } from './colors';
import { cellOf } from './layout';
import type { GameState, PropertyState } from './types';

const SYMBOL: Record<string, string> = { go: 'GO', jail: 'JAIL', free_parking: 'FREE PARKING', go_to_jail: 'GO TO JAIL', chance: '?', community_chest: '✉', railroad: '🚂', utility: '💡' };

interface Props {
  state: GameState;
  /** Where each token is drawn right now (it walks towards the state's position). */
  shown: Record<string, number>;
  /** The space to pulse: the property being auctioned or just bought. */
  highlight: number | null;
  children: ReactNode;
}

export function Board({ state, shown, highlight, children }: Props) {
  const seat = new Map(state.players.map((p, i) => [p.id, i]));
  const byIndex = new Map<number, PropertyState>(state.properties.map((p) => [p.spaceIndex, p]));
  return (
    <div className="board">
      {BOARD.map((space) => {
        const { row, col, side, corner } = cellOf(space.index);
        const prop = byIndex.get(space.index);
        const ownerSeat = prop?.ownerId ? seat.get(prop.ownerId) : undefined;
        const here = state.players.filter((p) => !p.bankrupt && !p.left && (shown[p.id] ?? p.position) === space.index);
        const classes = ['space', `side-${side}`, corner ? 'corner' : '', `kind-${space.kind}`, prop?.mortgaged ? 'mortgaged' : '', highlight === space.index ? 'highlight' : ''];
        return (
          <div key={space.index} className={classes.filter(Boolean).join(' ')} style={{ gridRow: row, gridColumn: col }} title={`${space.name}${prop?.ownerId ? ` — ${state.players.find((p) => p.id === prop.ownerId)?.name ?? ''}` : ''}`}>
            {space.kind === 'street' && <div className="band" style={{ background: GROUP_COLORS[space.group] }}>{prop && prop.buildings > 0 && <Buildings level={prop.buildings} />}</div>}
            <div className="name">
              {SYMBOL[space.kind] && !corner && <span className="symbol">{SYMBOL[space.kind]}</span>}
              <span>{space.name}</span>
            </div>
            {'price' in space && <div className="price">${space.price}</div>}
            {space.kind === 'tax' && <div className="price">${space.amount}</div>}
            {corner && <div className="corner-label">{SYMBOL[space.kind]}</div>}
            {ownerSeat !== undefined && <div className="owner" style={{ background: seatColor(ownerSeat) }} />}
            {space.kind === 'free_parking' && state.freeParkingPot > 0 && <div className="pot">${state.freeParkingPot}</div>}
            <div className="tokens">
              {here.map((p) => (
                <span key={p.id} className={`token ${p.id === state.players[state.currentPlayerIndex]?.id ? 'active' : ''}`} style={{ borderColor: seatColor(seat.get(p.id) ?? 0) } as CSSProperties} title={p.name}>
                  {pieceGlyph(p.token)}
                </span>
              ))}
            </div>
            {space.index === 10 && here.some((p) => p.inJail) && <div className="bars" aria-label="in jail" />}
          </div>
        );
      })}
      <div className="centre">{children}</div>
    </div>
  );
}

/** One to four green houses, or a red hotel. */
function Buildings({ level }: { level: number }) {
  if (level >= 5) return <span className="hotel" title="hotel" />;
  return (
    <>
      {Array.from({ length: level }, (_, i) => (
        <span key={i} className="house" title="house" />
      ))}
    </>
  );
}
