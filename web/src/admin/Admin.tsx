import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../api';
import { Boards } from '../Leaderboard';
import { adminApi, adminSession, canAbort, canRestart, formatUptime, type AdminGame, type AdminPlayer, type GameMode, type Overview, type Scope } from './adminApi';

const PHASE_LABEL: Record<string, string> = {
  lobby: 'Lobby', awaiting_roll: 'Playing', awaiting_buy_decision: 'Playing', auction: 'Auction', resolving_debt: 'Debt', awaiting_end_turn: 'Playing', finished: 'Finished',
};

export function AdminPage() {
  const [token, setToken] = useState<string | null>(adminSession.load);
  const signOut = useCallback(() => {
    adminSession.clear();
    setToken(null);
  }, []);
  return (
    <main className="admin">
      <header className="admin-head">
        <h1>Organiser dashboard</h1>
        <nav>
          <a href="#/">Watch games</a>
          <a href="#/leaderboard">Leaderboard</a>
          <a href="#/docs">API docs</a>
          {token && <button className="link" onClick={() => { void adminApi.logout(token).catch(() => undefined); signOut(); }}>Log out</button>}
        </nav>
      </header>
      {token ? <Dashboard token={token} signOut={signOut} /> : <LoginForm onLogin={(t) => { adminSession.save(t); setToken(t); }} />}
    </main>
  );
}

/** The password gate. Nothing about the tournament is fetched or shown before it is passed. */
export function LoginForm({ onLogin, login = adminApi.login }: { onLogin: (token: string) => void; login?: typeof adminApi.login }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    setBusy(true);
    try {
      onLogin((await login(password)).token);
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'NOT_ADMIN' ? 'Wrong password.' : err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };
  return (
    <form className="admin-login panel" onSubmit={(e) => void submit(e)}>
      <h2>Password required</h2>
      <input type="password" autoFocus placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
      {error && <div className="error banner">{error}</div>}
      <button type="submit" disabled={busy || password === ''}>Log in</button>
    </form>
  );
}

interface Data {
  overview: Overview;
  games: AdminGame[];
  players: AdminPlayer[];
}

function Dashboard({ token, signOut }: { token: string; signOut: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);

  const load = useCallback(async () => {
    try {
      const [overview, games, players] = await Promise.all([adminApi.overview(token), adminApi.games(token), adminApi.players(token)]);
      setData({ overview, games: games.games, players: players.players });
      setProblem(null);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NOT_ADMIN') return signOut(); // the session ended (or the server restarted)
      setProblem(e instanceof Error ? e.message : String(e));
    }
  }, [token, signOut]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load]);

  /** Runs a command, says what happened, and refreshes. `confirmation` is asked first; cancelling does nothing. */
  const run = useCallback(
    async (confirmation: string | null, command: () => Promise<unknown>, done: (result: unknown) => string) => {
      if (confirmation && !window.confirm(confirmation)) return;
      try {
        setNotice(done(await command()));
        setProblem(null);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'NOT_ADMIN') return signOut();
        setProblem(e instanceof Error ? e.message : String(e));
        setNotice(null);
      }
      await load();
    },
    [load, signOut],
  );

  const restartServer = () =>
    void run('Restart the server? Everyone is disconnected for a few seconds. Games and results are kept.', async () => {
      await adminApi.restartServer(token);
      setRestarting(true);
      return null;
    }, () => 'Restarting…');

  // After a restart the organiser's session is gone (it lives in the server's memory). Wait for the server to go
  // down and come back, then ask for the password again. If it never goes down, the restart did not happen: stop waiting.
  useEffect(() => {
    if (!restarting) return;
    let sawDown = false;
    let ticks = 0;
    const timer = setInterval(async () => {
      ticks += 1;
      try {
        const up = (await fetch('/health')).ok;
        if (up && (sawDown || ticks > 12)) {
          setRestarting(false);
          signOut();
        }
      } catch {
        sawDown = true;
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [restarting, signOut]);

  if (restarting) return <div className="panel"><h2>Restarting the server…</h2><p className="muted">You will be asked to log in again once it is back.</p></div>;
  if (!data) return <p className="muted">{problem ?? 'Loading…'}</p>;
  return (
    <>
      {problem && <div className="error banner">{problem}</div>}
      {notice && <div className="notice banner">{notice}</div>}
      <GameModePanel
        mode={data.overview.gameMode}
        onChange={(mode) =>
          void run(
            `Switch to ${mode} mode? New ${mode === 'sandbox' ? 'tournament' : 'sandbox'} games will be refused. Games already being played carry on.`,
            () => adminApi.setGameMode(token, mode),
            () => `Now in ${mode} mode.`,
          )
        }
      />
      <OverviewCards overview={data.overview} onUnban={(name) => void run(null, () => adminApi.unban(token, name), () => `${name} can register again.`)} />
      <GamesTable
        games={data.games}
        onRestart={(g) => void run(`Restart game ${g.id.slice(0, 8)}? Everyone starts again from scratch with the same players.`, () => adminApi.restartGame(token, g.id), () => 'Game restarted.')}
        onAbort={(g) => void run(`End game ${g.id.slice(0, 8)} without a result? Nobody is scored.`, () => adminApi.abortGame(token, g.id), () => 'Game ended.')}
        onDelete={(g) => void run(`Delete game ${g.id.slice(0, 8)} and its history? This cannot be undone.`, () => adminApi.deleteGame(token, g.id), () => 'Game deleted.')}
        onDeletePlayed={() =>
          void run(
            'Delete ALL finished games, their history and both leaderboards? Games in progress and players are kept. This cannot be undone.',
            () => adminApi.deletePlayedGames(token),
            (r) => {
              const { deletedGames, clearedResults } = r as { deletedGames: number; clearedResults: number };
              return `Deleted ${deletedGames} finished game${deletedGames === 1 ? '' : 's'} and ${clearedResults} result${clearedResults === 1 ? '' : 's'}.`;
            },
          )
        }
      />
      <PlayersTable
        players={data.players}
        onRemove={(p, ban) =>
          void run(
            `${ban ? 'Remove and BAN' : 'Remove'} ${p.name}? They leave any game they are in and their token stops working.${ban ? ' The name cannot be registered again.' : ''}`,
            () => adminApi.removePlayer(token, p.id, ban),
            () => `${p.name} was ${ban ? 'removed and banned' : 'removed'}.`,
          )
        }
      />
      <LeaderboardPanel
        overview={data.overview}
        onClear={(scope) =>
          void run(
            `Delete ${scope === 'all' ? 'ALL' : scope} leaderboard results? This cannot be undone.`,
            () => adminApi.clearLeaderboard(token, scope),
            (r) => `Cleared ${(r as { clearedResults: number }).clearedResults} result${(r as { clearedResults: number }).clearedResults === 1 ? '' : 's'}.`,
          )
        }
      />
      <section className="admin-section">
        <h2>Server</h2>
        <p className="muted">Up for {formatUptime(data.overview.uptimeSeconds)}.</p>
        <button className="danger" onClick={restartServer} disabled={!data.overview.canRestart}>Restart server</button>
        {!data.overview.canRestart && <p className="muted">This server cannot restart itself. Start it with <code>npm run serve</code> (or under pm2, systemd or Docker) and the button will work.</p>}
        {data.overview.canRestart && <p className="muted">The server exits and its supervisor (<code>npm run serve</code>) starts it again. Without a supervisor it simply stops.</p>}
      </section>
    </>
  );
}

const MODES: { mode: GameMode; label: string }[] = [
  { mode: 'sandbox', label: 'Sandbox' },
  { mode: 'tournament', label: 'Tournament' },
];

export function GameModePanel({ mode, onChange }: { mode: GameMode | null; onChange: (mode: GameMode) => void }) {
  return (
    <section className="admin-section">
      <h2>Game mode</h2>
      <div className="boards" role="group" aria-label="Game mode">
        {MODES.map((m) => (
          <button key={m.mode} aria-pressed={mode === m.mode} onClick={() => mode !== m.mode && onChange(m.mode)}>{m.label}</button>
        ))}
      </div>
      <p className="muted">
        {mode === 'sandbox' && 'Only sandbox games against the engine\'s bots can be started.'}
        {mode === 'tournament' && 'Only tournament games can be started. Sandbox games are refused.'}
        {mode === null && 'Both kinds of game can be started. Choose one to restrict it.'}
      </p>
    </section>
  );
}

export function OverviewCards({ overview, onUnban }: { overview: Overview; onUnban: (name: string) => void }) {
  const playing = ['awaiting_roll', 'awaiting_buy_decision', 'auction', 'resolving_debt', 'awaiting_end_turn'].reduce((n, p) => n + (overview.games[p] ?? 0), 0);
  return (
    <section className="admin-section">
      <div className="cards">
        <div className="stat"><b>{playing}</b><span>games in play</span></div>
        <div className="stat"><b>{overview.games.lobby ?? 0}</b><span>open rooms</span></div>
        <div className="stat"><b>{overview.games.finished ?? 0}</b><span>finished games</span></div>
        <div className="stat"><b>{overview.players}</b><span>registered players</span></div>
        <div className="stat"><b>{overview.leaderboardPlayers.real}</b><span>on the tournament board</span></div>
        <div className="stat"><b>{overview.leaderboardPlayers.sandbox}</b><span>on the practice board</span></div>
      </div>
      {overview.bannedNames.length > 0 && (
        <p className="muted">
          Banned names:{' '}
          {overview.bannedNames.map((n) => (
            <span key={n} className="chip">{n} <button className="link" onClick={() => onUnban(n)}>lift</button></span>
          ))}
        </p>
      )}
    </section>
  );
}

export function GamesTable({ games, onRestart, onAbort, onDelete, onDeletePlayed }: { games: AdminGame[]; onRestart: (g: AdminGame) => void; onAbort: (g: AdminGame) => void; onDelete: (g: AdminGame) => void; onDeletePlayed: () => void }) {
  return (
    <section className="admin-section">
      <h2>Games <span className="count">{games.length}</span></h2>
      <div className="actions">
        <button className="danger" onClick={onDeletePlayed}>Delete all played games and stats</button>
      </div>
      {games.length === 0 ? <p className="muted">No games.</p> : (
        <table className="admin-table">
          <thead><tr><th>Game</th><th>Status</th><th>Players</th><th></th></tr></thead>
          <tbody>
            {games.map((g) => (
              <tr key={g.id}>
                <td><a href={`#/game/${g.id}`} title="Watch">{g.id.slice(0, 8)}</a>{g.sandbox && <span className="tag">sandbox</span>}</td>
                <td>{PHASE_LABEL[g.phase] ?? g.phase}</td>
                <td>{g.players.map((p) => (p.left || p.bankrupt ? `${p.name} (out)` : p.name)).join(', ') || <span className="muted">empty</span>}</td>
                <td className="actions">
                  <button disabled={!canRestart(g)} onClick={() => onRestart(g)} title="Start over with the same players">Restart</button>
                  <button disabled={!canAbort(g)} onClick={() => onAbort(g)} title="End without a result">End</button>
                  <button className="danger" onClick={() => onDelete(g)}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function PlayersTable({ players, onRemove }: { players: AdminPlayer[]; onRemove: (p: AdminPlayer, ban: boolean) => void }) {
  const [filter, setFilter] = useState('');
  const shown = players.filter((p) => p.name.toLowerCase().includes(filter.trim().toLowerCase()));
  return (
    <section className="admin-section">
      <h2>Players <span className="count">{players.length}</span></h2>
      <input className="filter" placeholder="Search by name" value={filter} onChange={(e) => setFilter(e.target.value)} />
      {shown.length === 0 ? <p className="muted">No players.</p> : (
        <table className="admin-table">
          <thead><tr><th>Name</th><th>In game</th><th></th></tr></thead>
          <tbody>
            {shown.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>{p.activeGameId ? <a href={`#/game/${p.activeGameId}`}>{p.activeGameId.slice(0, 8)}</a> : <span className="muted">–</span>}</td>
                <td className="actions">
                  <button onClick={() => onRemove(p, false)}>Remove</button>
                  <button className="danger" onClick={() => onRemove(p, true)}>Remove &amp; ban</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function LeaderboardPanel({ overview, onClear }: { overview: Overview; onClear: (scope: Scope) => void }) {
  const { real, sandbox } = overview.leaderboardPlayers;
  return (
    <section className="admin-section">
      <h2>Leaderboard</h2>
      <p className="muted">{real} players on the tournament board, {sandbox} on the practice board. Clearing cannot be undone.</p>
      {/* Keyed by the counts so that clearing shows at once; opens on whichever board has something on it. */}
      <Boards key={`${real}-${sandbox}`} initial={real === 0 && sandbox > 0 ? 'sandbox' : 'real'} />
      <div className="actions">
        <button className="danger" onClick={() => onClear('real')}>Clear tournament results</button>
        <button className="danger" onClick={() => onClear('sandbox')}>Clear practice results</button>
        <button className="danger" onClick={() => onClear('all')}>Clear everything</button>
      </div>
    </section>
  );
}
