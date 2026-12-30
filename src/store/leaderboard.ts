/** One player's row on the leaderboard. Rows are keyed by the player's id (a GUID), so a player appears once. */
export interface LeaderboardEntry {
  /** 1 = top. Players level on points, wins and games share a rank (1, 1, 3). */
  rank: number;
  playerId: string;
  name: string;
  /** Total points over every finished game. */
  points: number;
  /** Finished games played. */
  games: number;
  /** Games finished in 1st place. */
  wins: number;
}

/** What one finished game earned one player. Kept after the game itself is cleaned up. */
export interface GameResult {
  gameId: string;
  playerId: string;
  name: string;
  place: number;
  /** How many players the game had. */
  players: number;
  points: number;
  finishedAt: number;
  /** Played in a sandbox room (against bots) rather than as a real game. */
  sandbox: boolean;
}

/** Which results a leaderboard adds up: real (tournament) games, sandbox games, or both. */
export type LeaderboardScope = 'real' | 'sandbox' | 'all';

/** Whether a result belongs in the scope. */
export function inScope(result: Pick<GameResult, 'sandbox'>, scope: LeaderboardScope): boolean {
  return scope === 'all' || (scope === 'sandbox') === result.sandbox;
}

/**
 * Orders rows best first: more points, then more wins, then fewer games (the same points from fewer
 * games is better play). Ties keep the player id order, so pages are stable, but share a rank.
 */
export function rankEntries(rows: Omit<LeaderboardEntry, 'rank'>[]): LeaderboardEntry[] {
  const sorted = [...rows].sort((a, b) => b.points - a.points || b.wins - a.wins || a.games - b.games || (a.playerId < b.playerId ? -1 : a.playerId > b.playerId ? 1 : 0));
  let rank = 0;
  return sorted.map((row, i) => {
    const prev = sorted[i - 1];
    if (!prev || prev.points !== row.points || prev.wins !== row.wins || prev.games !== row.games) rank = i + 1;
    return { ...row, rank };
  });
}

/** Totals for one player from their game results. */
export function totals(results: GameResult[]): Omit<LeaderboardEntry, 'rank'> | undefined {
  const last = results.at(-1);
  if (!last) return undefined;
  return {
    playerId: last.playerId,
    name: last.name,
    points: results.reduce((sum, r) => sum + r.points, 0),
    games: results.length,
    wins: results.filter((r) => r.place === 1).length,
  };
}
