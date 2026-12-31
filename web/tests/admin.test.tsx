import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameModePanel, GamesTable, LeaderboardPanel, LoginForm, OverviewCards, PlayersTable } from '../src/admin/Admin';
import { adminApi, adminSession, canAbort, canRestart, formatUptime, type AdminGame, type Overview } from '../src/admin/adminApi';
import { parseRoute } from '../src/route';

const noop = () => undefined;
const overview: Overview = { gameMode: 'sandbox', games: { lobby: 1, awaiting_roll: 2, auction: 1, finished: 5 }, players: 9, bannedNames: ['Cheater'], leaderboardPlayers: { real: 4, sandbox: 2 }, startedAt: 0, uptimeSeconds: 90, canRestart: true };
const game = (phase: string, extra: Partial<AdminGame> = {}): AdminGame => ({ id: 'abcdef12-0000', phase, sandbox: false, startsAt: null, eventSeq: 3, players: [{ id: 'p1', name: 'Ann', bankrupt: false, left: false }, { id: 'p2', name: 'Bo', bankrupt: true, left: false }], ...extra });

describe('the admin route', () => {
  it('is #/admin', () => {
    expect(parseRoute('#/admin')).toEqual({ page: 'admin' });
    expect(parseRoute('#/admin/')).toEqual({ page: 'admin' });
    expect(parseRoute('#/administrator')).toEqual({ page: 'game', id: null });
  });
});

describe('the game mode switch', () => {
  it('marks the mode in force, and neither when the engine allows both', () => {
    const html = renderToStaticMarkup(<GameModePanel mode="tournament" onChange={noop} />);
    expect(html).toMatch(/aria-pressed="false"[^>]*>Sandbox/);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Tournament/);
    expect(renderToStaticMarkup(<GameModePanel mode={null} onChange={noop} />)).not.toContain('aria-pressed="true"');
  });
});

describe('the password gate', () => {
  it('shows only a password box before login', () => {
    const html = renderToStaticMarkup(<LoginForm onLogin={noop} />);
    expect(html).toContain('type="password"');
    expect(html).toContain('Password required');
    expect(html).not.toContain('Restart server');
  });
});

describe('what the organiser can do', () => {
  it('can restart only a game under way, and end any that is not over', () => {
    expect(['awaiting_roll', 'auction', 'resolving_debt'].every((p) => canRestart({ phase: p }))).toBe(true);
    expect(canRestart({ phase: 'lobby' })).toBe(false);
    expect(canRestart({ phase: 'finished' })).toBe(false);
    expect(canAbort({ phase: 'lobby' })).toBe(true);
    expect(canAbort({ phase: 'finished' })).toBe(false);
  });

  it('shows each game with its controls, and disables what does not apply', () => {
    const html = renderToStaticMarkup(<GamesTable onDeletePlayed={noop} games={[game('awaiting_roll'), game('finished', { id: 'ffff0000-1111', sandbox: true })]} onRestart={noop} onAbort={noop} onDelete={noop} />);
    expect(html).toContain('abcdef12');
    expect(html).toContain('Bo (out)');
    expect(html).toContain('sandbox');
    expect(html.match(/disabled=""/g)).toHaveLength(2); // the finished game can be neither restarted nor ended
    expect(html).toContain('href="#/game/abcdef12-0000"');
  });

  it('shows the counts and lets a ban be lifted', () => {
    const html = renderToStaticMarkup(<OverviewCards overview={overview} onUnban={noop} />);
    expect(html).toContain('<b>3</b><span>games in play');
    expect(html).toContain('<b>9</b><span>registered players');
    expect(html).toContain('Cheater');
    expect(html).toContain('lift');
  });

  it('lists players with remove and ban', () => {
    const html = renderToStaticMarkup(<PlayersTable players={[{ id: 'x', name: 'Ann', createdAt: null, activeGameId: 'g1234567-0' }]} onRemove={noop} />);
    expect(html).toContain('Ann');
    expect(html).toContain('Remove &amp; ban');
    expect(html).toContain('g1234567');
  });

  it('offers to clear each leaderboard separately', () => {
    const html = renderToStaticMarkup(<LeaderboardPanel overview={overview} onClear={noop} />);
    expect(html).toContain('Clear tournament results');
    expect(html).toContain('Clear practice results');
    expect(html).toContain('Practice</button>');
    expect(html).toContain('Clear everything');
  });

  it('formats an uptime', () => {
    expect([5, 90, 3700, 90000].map(formatUptime)).toEqual(['5s', '1m 30s', '1h 1m', '1d 1h']);
  });
});

describe('the admin API client', () => {
  afterEach(() => vi.unstubAllGlobals());
  const stub = (status: number, body: unknown) => {
    const fn = vi.fn(async () => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal('fetch', fn);
    return fn;
  };

  it('sends the password to the login endpoint, with no token', async () => {
    const fn = stub(200, { token: 't', expiresAt: 1 });
    await adminApi.login('monopoly');
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/admin/login');
    expect(JSON.parse(String(init.body))).toEqual({ password: 'monopoly' });
    expect((init.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it('sends the admin token, and the scope when clearing', async () => {
    const fn = stub(200, { scope: 'sandbox', clearedResults: 2 });
    await adminApi.clearLeaderboard('tok', 'sandbox');
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/admin/leaderboard/clear');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok');
    expect(JSON.parse(String(init.body))).toEqual({ scope: 'sandbox' });
  });

  it('reports a wrong password as NOT_ADMIN', async () => {
    stub(401, { error: { code: 'NOT_ADMIN', message: 'Wrong password' } });
    await expect(adminApi.login('x')).rejects.toMatchObject({ status: 401, code: 'NOT_ADMIN' });
  });

  it('keeps the session in session storage', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
    expect(adminSession.load()).toBeNull();
    adminSession.save('abc');
    expect(adminSession.load()).toBe('abc');
    adminSession.clear();
    expect(adminSession.load()).toBeNull();
  });
});
