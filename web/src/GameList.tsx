import { pieceGlyph } from './colors';
import { seatColor } from './colors';
import type { GameSummary } from './types';
import type { LiveGames } from './useLiveGames';

const PHASE: Record<string, string> = {
  awaiting_roll: 'rolling',
  awaiting_buy_decision: 'buying',
  awaiting_end_turn: 'ending turn',
  auction: 'auction',
  resolving_debt: 'in debt',
};

/** Picks one game at random (or none, if there are none). `random` is injectable so the choice can be tested. */
export function pickRandom(games: readonly GameSummary[], random: () => number = Math.random): GameSummary | null {
  return games.length === 0 ? null : (games[Math.min(games.length - 1, Math.floor(random() * games.length))] ?? null);
}

/** The left-hand list of games being played. Click one to watch it. */
export function GameList({ live, selected, onSelect }: { live: LiveGames; selected: string | null; onSelect: (id: string) => void }) {
  return (
    <nav className="game-list" aria-label="Games being played">
      <h2>
        Live games {live.loaded && <span className="count">{live.total}</span>}
        <a className="demo-link" href="/demo" title="Start a game of four bots to watch (needs the dev or preview server)">+ demo game</a>
      </h2>
      <a className="docs-link" href="#/leaderboard">Leaderboard →</a>
      <a className="docs-link" href="#/docs">API docs for bot builders →</a>
      {live.error && <div className="error banner">{live.error.message}</div>}
      {live.loaded && live.games.length === 0 && !live.error && <p className="muted">Nobody is playing right now. This list refreshes by itself.</p>}
      {!live.loaded && !live.error && <p className="muted">Looking for games…</p>}
      <ul>
        {live.games.map((g) => {
          const turn = g.players.find((p) => p.id === g.currentPlayerId);
          const alive = g.players.filter((p) => !p.bankrupt && !p.left);
          return (
            <li key={g.id}>
              <button className={`game-item ${g.id === selected ? 'selected' : ''}`} onClick={() => onSelect(g.id)} aria-current={g.id === selected ? 'true' : undefined}>
                <span className="game-players">
                  {g.players.map((p, seat) => (
                    <span key={p.id} className={`game-player ${p.bankrupt || p.left ? 'out' : ''}`} style={{ borderColor: seatColor(seat) }} title={`${p.name} · $${p.cash}`}>
                      {pieceGlyph(p.token)}
                    </span>
                  ))}
                </span>
                <span className="game-names">{g.players.map((p) => p.name).join(' · ')}</span>
                <span className="game-meta">
                  {alive.length} playing · {turn ? `${turn.name} ${PHASE[g.phase] ?? ''}` : (PHASE[g.phase] ?? g.phase)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
