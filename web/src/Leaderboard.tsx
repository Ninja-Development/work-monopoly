import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api';
import type { Leaderboard } from './types';
import { useViewer } from './useViewer';

export const PAGE_SIZE = 25;
const REFRESH_MS = 20_000;

/** Points per game to one decimal, so a player with few games is not mistaken for a better one by the points column alone. */
export function perGame(points: number, games: number): string {
  return games === 0 ? '–' : (points / games).toFixed(1);
}

/** Share of games won, as a whole percentage. */
export function winRate(wins: number, games: number): string {
  return games === 0 ? '–' : `${Math.round((wins / games) * 100)}%`;
}

/** The standings table. It only draws: `LeaderboardPage` fetches. */
export function LeaderboardTable({ board, offset, meId }: { board: Leaderboard; offset: number; meId?: string }) {
  if (board.total === 0) return <p className="muted">No game has been finished yet. Results appear here as soon as one ends, and are kept for good.</p>;
  return (
    <table className="board-table">
      <thead>
        <tr><th>#</th><th>Player</th><th className="num">Points</th><th className="num">Wins</th><th className="num">Games</th><th className="num">Win rate</th><th className="num">Points / game</th></tr>
      </thead>
      <tbody>
        {board.entries.map((e, i) => (
          <tr key={e.playerId} className={[e.rank <= 3 ? `podium p${e.rank}` : '', e.playerId === meId ? 'me' : ''].join(' ').trim()}>
            {/* The engine's rank, not the row number: players level on points, wins and games share a rank. */}
            <td className="rank" data-row={offset + i + 1}>{e.rank}</td>
            <td className="who">{e.name}</td>
            <td className="num strong">{e.points}</td>
            <td className="num">{e.wins}</td>
            <td className="num">{e.games}</td>
            <td className="num">{winRate(e.wins, e.games)}</td>
            <td className="num">{perGame(e.points, e.games)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function LeaderboardPage() {
  const { viewer, error, renew } = useViewer();
  return (
    <main className="leaderboard">
      <a href="#/">← Watch games</a>
      <h1>Leaderboard</h1>
      <p className="muted">
        Every finished game is recorded permanently and adds to these totals. 1st place earns 4 points, 2nd 3, 3rd 2, and whoever finishes last gets 0, however many played.
        Ties on points are broken by wins, then by fewer games played.
      </p>
      {viewer ? <Standings token={viewer.token} renew={renew} /> : error ? <div className="error banner">{error}</div> : <p className="muted">Joining as a viewer…</p>}
    </main>
  );
}

function Standings({ token, renew }: { token: string; renew: () => void }) {
  const [offset, setOffset] = useState(0);
  const [board, setBoard] = useState<Leaderboard | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        const b = await api.leaderboard(token, PAGE_SIZE, offset, signal);
        setBoard(b);
        setProblem(null);
        // Players leave the board never, so a page past the end only happens if the offset is stale: go back to the last page.
        if (b.entries.length === 0 && b.total > 0 && offset > 0) setOffset(Math.max(0, Math.floor((b.total - 1) / PAGE_SIZE) * PAGE_SIZE));
      } catch (e) {
        if (signal.aborted) return;
        if (e instanceof ApiError && e.status === 401) return renew(); // the token expired: register a fresh viewer
        setProblem(e instanceof Error ? e.message : String(e));
      }
    },
    [token, offset, renew],
  );

  useEffect(() => {
    const ctl = new AbortController();
    void load(ctl.signal);
    const timer = setInterval(() => void load(ctl.signal), REFRESH_MS);
    return () => {
      ctl.abort();
      clearInterval(timer);
    };
  }, [load]);

  const pages = board ? Math.max(1, Math.ceil(board.total / PAGE_SIZE)) : 1;
  const page = Math.floor(offset / PAGE_SIZE) + 1;
  return (
    <>
      {problem && <div className="error banner">{problem}</div>}
      {!board && !problem && <p className="muted">Loading…</p>}
      {board && (
        <>
          <p className="muted">{board.total} {board.total === 1 ? 'player has' : 'players have'} finished at least one game.</p>
          <LeaderboardTable board={board} offset={offset} />
          {pages > 1 && (
            <div className="pager">
              <button disabled={offset === 0} onClick={() => setOffset(offset - PAGE_SIZE)}>← Previous</button>
              <span>Page {page} of {pages}</span>
              <button disabled={page >= pages} onClick={() => setOffset(offset + PAGE_SIZE)}>Next →</button>
            </div>
          )}
        </>
      )}
    </>
  );
}
