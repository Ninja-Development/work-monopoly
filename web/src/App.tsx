import { useCallback, useEffect, useRef, useState } from 'react';
import { AuctionPanel } from './Auction';
import { Board } from './Board';
import { CardPopup } from './CardPopup';
import { describeTrade, statusLine } from './describe';
import { Dice } from './Dice';
import { EventLog } from './EventLog';
import { GameList, pickRandom } from './GameList';
import { Players } from './Players';
import { useGame } from './useGame';
import { useLiveGames } from './useLiveGames';
import { useViewer } from './useViewer';
import { Docs } from './docs/Docs';
import { LeaderboardPage } from './Leaderboard';
import { AdminPage } from './admin/Admin';
import { parseRoute } from './route';
import { useWalkers } from './useWalkers';

/** The game being watched lives in the address (#/game/<id>), so a view can be bookmarked and shared. */
function useGameIdFromHash(): [string | null, (id: string, replace?: boolean) => void] {
  const read = () => {
    const raw = /^#\/game\/([^/]+)/.exec(location.hash)?.[1];
    return raw ? decodeURIComponent(raw) : null;
  };
  const [id, setId] = useState(read);
  useEffect(() => {
    const on = () => setId(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const open = useCallback((next: string, replace = false) => {
    const hash = `#/game/${encodeURIComponent(next)}`;
    if (replace) location.replace(hash); // choosing for the visitor should not add a history entry to back out of
    else location.hash = hash;
  }, []);
  return [id, open];
}

/** Which page the address asks for. The docs need no identity, so they are shown without registering a viewer. */
export function App() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const route = parseRoute(hash);
  if (route.page === 'docs') return <Docs anchor={route.anchor} />;
  if (route.page === 'leaderboard') return <LeaderboardPage />;
  if (route.page === 'admin') return <AdminPage />;
  return <Watcher />;
}

function Watcher() {
  const { viewer, error, renew } = useViewer();
  if (!viewer) {
    return (
      <main className="centered">
        <div className="panel">{error ? <p className="error">{error}</p> : 'Joining as a viewer…'}</div>
      </main>
    );
  }
  return <Shell token={viewer.token} renew={renew} />;
}

function Shell({ token, renew }: { token: string; renew: () => void }) {
  const [gameId, open] = useGameIdFromHash();
  const live = useLiveGames(token, renew);
  // Arriving with no game in the address: watch one at random, once. After that the visitor chooses.
  const chose = useRef(false);
  useEffect(() => {
    if (gameId) chose.current = true;
    if (chose.current || !live.loaded) return;
    const pick = pickRandom(live.games);
    if (pick) {
      chose.current = true;
      open(pick.id, true);
    }
  }, [gameId, live.loaded, live.games, open]);

  return (
    <div className="shell">
      <GameList live={live} selected={gameId} onSelect={(id) => open(id)} />
      {gameId ? (
        <Watch key={gameId} gameId={gameId} token={token} renew={renew} />
      ) : (
        <main className="centered">
          <div className="panel">
            <h1>Monopoly</h1>
            <p>{live.loaded ? 'No game is being played right now. One will open here as soon as there is one.' : 'Looking for a game to watch…'}</p>
          </div>
        </main>
      )}
    </div>
  );
}

function Watch({ gameId, token, renew }: { gameId: string; token: string; renew: () => void }) {
  const { state, events, liveAfter, error } = useGame(gameId, token);
  const shown = useWalkers(state?.players ?? []);
  if (error && !state) {
    return (
      <main className="centered">
        <div className="panel">
          <h1>Cannot watch this game</h1>
          <p className="error">{error.message}</p>
          {error.status === 401 && <button onClick={renew}>Register again</button>}
        </div>
      </main>
    );
  }
  if (!state) return <main className="centered"><div className="panel">Loading…</div></main>;

  const nameOf = (id: string) => state.players.find((p) => p.id === id)?.name ?? 'Someone';
  const current = state.players[state.currentPlayerIndex];
  const lastRollEvent = [...events].reverse().find((r) => r.event.type === 'dice_rolled');
  const auctionSpace = state.auction?.spaceIndex ?? null;
  const winner = state.winnerId ? nameOf(state.winnerId) : null;

  return (
    <div className="layout">
      <div className="board-wrap">
        <Board state={state} shown={shown} highlight={auctionSpace} >
          <div className="centre-inner">
            <div className="title">MONOPOLY</div>
            {state.phase === 'auction' ? (
              <AuctionPanel state={state} />
            ) : (
              <>
                <Dice roll={state.lastRoll} rollKey={lastRollEvent?.seq ?? 0} />
                <div className="status">{statusLine(state.phase, current?.name ?? '', state.debts.map((d) => nameOf(d.debtorId)))}</div>
              </>
            )}
            <CardPopup events={events} liveAfter={liveAfter} nameOf={nameOf} />
            {state.phase === 'finished' && (
              <div className="winner">
                <div>🏆 {winner ?? 'Nobody'} wins</div>
                <ol>
                  {state.placements.map((p) => (
                    <li key={p.playerId}>{p.name} — {p.points} pts</li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        </Board>
      </div>
      <aside className="side">
        <header>
          <span className="muted">{state.phase === 'finished' ? 'Finished' : 'Live'}</span>
          <span className="muted">bank: {state.bank.houses} houses · {state.bank.hotels} hotels</span>
        </header>
        {error && <div className="error banner">{error.message} — retrying…</div>}
        <Players state={state} />
        {state.trades.length > 0 && (
          <div className="trades">
            <h3>Open trades</h3>
            {state.trades.map((t) => (
              <div key={t.id} className="trade">{describeTrade(t, nameOf)}</div>
            ))}
          </div>
        )}
        <h3>What just happened</h3>
        <EventLog events={events} state={state} />
      </aside>
    </div>
  );
}
