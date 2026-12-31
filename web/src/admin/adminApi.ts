import { call } from '../api';

const KEY = 'work-monopoly.admin';

/** The organiser's token lives in session storage: it ends with the tab, and is never shared between visits. */
export const adminSession = {
  load: (): string | null => {
    try {
      return sessionStorage.getItem(KEY);
    } catch {
      return null;
    }
  },
  save: (token: string) => sessionStorage.setItem(KEY, token),
  clear: () => sessionStorage.removeItem(KEY),
};

export type Scope = 'real' | 'sandbox' | 'all';

export type GameMode = 'sandbox' | 'tournament';

export interface Overview {
  /** null when the engine does not restrict it. */
  gameMode: GameMode | null;
  games: Record<string, number>;
  players: number;
  bannedNames: string[];
  leaderboardPlayers: { real: number; sandbox: number };
  startedAt: number;
  uptimeSeconds: number;
  canRestart: boolean;
}
export interface AdminGame {
  id: string;
  phase: string;
  sandbox: boolean;
  startsAt: number | null;
  eventSeq: number;
  players: { id: string; name: string; bankrupt: boolean; left: boolean }[];
}
export interface AdminPlayer {
  id: string;
  name: string;
  createdAt: string | null;
  activeGameId: string | null;
}

const get = <T>(token: string, path: string) => call<T>(`/admin${path}`, token);
const post = <T>(token: string, path: string, body?: unknown) => call<T>(`/admin${path}`, token, { method: 'POST', body: body ?? {} });

export const adminApi = {
  login: (password: string) => call<{ token: string; expiresAt: number }>('/admin/login', null, { method: 'POST', body: { password } }),
  logout: (token: string) => post(token, '/logout'),
  overview: (token: string) => get<Overview>(token, '/overview'),
  games: (token: string) => get<{ games: AdminGame[]; total: number }>(token, '/games'),
  players: (token: string) => get<{ players: AdminPlayer[] }>(token, '/players'),
  restartGame: (token: string, id: string) => post(token, `/games/${encodeURIComponent(id)}/restart`),
  abortGame: (token: string, id: string) => post(token, `/games/${encodeURIComponent(id)}/abort`),
  deleteGame: (token: string, id: string) => post(token, `/games/${encodeURIComponent(id)}/delete`),
  deletePlayedGames: (token: string) => post<{ deletedGames: number; clearedResults: number }>(token, '/games/delete-played'),
  removePlayer: (token: string, id: string, ban: boolean) => post(token, `/players/${encodeURIComponent(id)}/remove`, { ban }),
  unban: (token: string, name: string) => post(token, '/bans/remove', { name }),
  clearLeaderboard: (token: string, scope: Scope) => post<{ scope: Scope; clearedResults: number }>(token, '/leaderboard/clear', { scope }),
  setGameMode: (token: string, mode: GameMode) => post<{ mode: GameMode }>(token, '/game-mode', { mode }),
  restartServer: (token: string) => post(token, '/server/restart'),
};

/** Whether a game is one an organiser can restart: under way, not in the lobby and not over. */
export const canRestart = (g: Pick<AdminGame, 'phase'>) => g.phase !== 'lobby' && g.phase !== 'finished';
/** Whether a game can be ended: anything not already over. */
export const canAbort = (g: Pick<AdminGame, 'phase'>) => g.phase !== 'finished';

export function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${seconds % 60}s` : `${seconds}s`;
}
