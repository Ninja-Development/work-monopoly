import { BOARD } from './boardData';
import { GROUP_COLORS, pieceGlyph, seatColor } from './colors';
import type { GameState } from './types';

export function Players({ state }: { state: GameState }) {
  const current = state.players[state.currentPlayerIndex]?.id;
  const debtors = new Set(state.debts.map((d) => d.debtorId));
  return (
    <div className="players">
      {state.players.map((p, seat) => {
        const owned = state.properties.filter((x) => x.ownerId === p.id);
        const out = p.bankrupt || p.left;
        const place = state.placements.find((x) => x.playerId === p.id);
        return (
          <div key={p.id} className={`player ${p.id === current && state.phase !== 'finished' ? 'turn' : ''} ${out ? 'out' : ''}`} style={{ borderLeftColor: seatColor(seat) }}>
            <div className="player-head">
              <span className="piece">{pieceGlyph(p.token)}</span>
              <strong>{p.name}</strong>
              {p.id === current && state.phase !== 'finished' && !out && <span className="badge turn-badge">{turnLabel(state)}</span>}
              {p.inJail && <span className="badge jail-badge">In jail</span>}
              {debtors.has(p.id) && <span className="badge debt-badge">In debt</span>}
              {p.bankrupt && <span className="badge">Bankrupt</span>}
              {p.left && !p.bankrupt && <span className="badge">Left</span>}
              {place && <span className="badge place-badge">#{place.place} · {place.points} pts</span>}
            </div>
            <div className="cash">${p.cash.toLocaleString('en-US')}{p.getOutOfJailCards > 0 && <span className="jail-card" title="Get Out of Jail Free"> 🎟 ×{p.getOutOfJailCards}</span>}</div>
            <div className="deeds">
              {owned.map((x) => {
                const s = BOARD[x.spaceIndex]!;
                const color = s.kind === 'street' ? GROUP_COLORS[s.group] : s.kind === 'railroad' ? '#555' : '#999';
                return <span key={x.spaceIndex} className={`deed ${x.mortgaged ? 'mortgaged' : ''}`} style={{ background: color }} title={`${s.name}${x.mortgaged ? ' (mortgaged)' : ''}${x.buildings ? ` · ${x.buildings === 5 ? 'hotel' : `${x.buildings} house${x.buildings > 1 ? 's' : ''}`}` : ''}`} />;
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function turnLabel(state: GameState): string {
  switch (state.phase) {
    case 'awaiting_roll': return 'to roll';
    case 'awaiting_buy_decision': return 'deciding to buy';
    case 'awaiting_end_turn': return 'finishing turn';
    case 'resolving_debt': return 'raising cash';
    case 'auction': return 'auction';
    default: return 'turn';
  }
}
