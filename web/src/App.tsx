import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from './api';
import { AuctionPanel } from './Auction';
import { Board } from './Board';
import { CardPopup } from './CardPopup';
import { forgetCredentials, loadCredentials, saveCredentials } from './credentials';
import { describeTrade, statusLine } from './describe';
import { Dice } from './Dice';
import { EventLog } from './EventLog';
import { Players } from './Players';
import { useGame } from './useGame';
import { useWalkers } from './useWalkers';
import type { Registration } from './types';

/** The game being watched lives in the address (#/game/<id>), so a view can be bookmarked and shared. */
function useGameIdFromHash(): [string | null, (id: string | null) => void] {
  const read = () => /^#\/game\/([^/]+)/.exec(location.hash)?.[1] ?? null;
  const [id, setId] = useState(read);
  useEffect(() => {
    const on = () => setId(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return [id, (next) => { location.hash = next ? `#/game/${encodeURIComponent(next)}` : ''; }];
}

export function App() {
  const [me, setMe] = useState<Registration | null>(loadCredentials);
  const [gameId, openGame] = useGameIdFromHash();
  // Opening a shared link should just work: with a game in the address, register a throwaway viewer name.
  useEffect(() => {
    if (me || !gameId) return;
    let cancelled = false;
    (async () => {
      for (let attempt = 0; attempt < 5 && !cancelled; attempt++) {
        try {
          const r = await api.register(`Viewer ${Math.random().toString(36).slice(2, 7)}`);
          if (!cancelled) { saveCredentials(r); setMe(r); }
          return;
        } catch (e) {
          if (!(e instanceof ApiError) || e.status === 0 || e.status === 429) return; // the welcome form shows the problem
        }
      }
    })();
    return () => { cancelled = true; };
  }, [me, gameId]);
  if (!me && gameId) return <main className="centered"><div className="panel">Joining as a viewer…</div></main>;
  if (!me) return <Welcome onRegistered={(r) => { saveCredentials(r); setMe(r); }} />;
  if (!gameId) return <Pick onOpen={openGame} name={me.name} onForget={() => { forgetCredentials(); setMe(null); }} />;
  return <Watch gameId={decodeURIComponent(gameId)} me={me} onLeave={() => openGame(null)} onForget={() => { forgetCredentials(); setMe(null); openGame(null); }} />;
}

function Welcome({ onRegistered }: { onRegistered: (r: Registration) => void }) {
  const [name, setName] = useState('Viewer');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onRegistered(await api.register(name.trim()));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="centered">
      <form className="panel" onSubmit={submit}>
        <h1>Work Monopoly</h1>
        <p>Watching a game needs a registered name, like every other client of the engine. Pick one that nobody else is using.</p>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoFocus aria-label="Your name" />
        <button disabled={busy || !name.trim()}>Start watching</button>
        {error && <p className="error">{error}</p>}
      </form>
    </main>
  );
}

function Pick({ onOpen, name, onForget }: { onOpen: (id: string) => void; name: string; onForget: () => void }) {
  const [id, setId] = useState('');
  return (
    <main className="centered">
      <form className="panel" onSubmit={(e) => { e.preventDefault(); if (id.trim()) onOpen(id.trim()); }}>
        <h1>Watch a game</h1>
        <p>Paste a game id. A bot prints it when it joins; the API returns it when a room is created.</p>
        <input value={id} onChange={(e) => setId(e.target.value)} placeholder="game id" autoFocus aria-label="Game id" />
        <button disabled={!id.trim()}>Watch</button>
        <p className="muted">Signed in as {name}. <a href="#" onClick={(e) => { e.preventDefault(); onForget(); }}>Use another name</a></p>
      </form>
    </main>
  );
}

function Watch({ gameId, me, onLeave, onForget }: { gameId: string; me: Registration; onLeave: () => void; onForget: () => void }) {
  const { state, events, liveAfter, error } = useGame(gameId, me.token);
  const shown = useWalkers(state?.players ?? []);
  if (error && !state) {
    return (
      <main className="centered">
        <div className="panel">
          <h1>Cannot watch this game</h1>
          <p className="error">{error.message}</p>
          <button onClick={onLeave}>Back</button>
          {error.status === 401 && <button onClick={onForget}>Register again</button>}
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
            <div className="title">WORK MONOPOLY</div>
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
          <button className="link" onClick={onLeave}>← Games</button>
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
