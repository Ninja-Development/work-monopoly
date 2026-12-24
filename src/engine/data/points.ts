/** Leaderboard points for finishing 1st, 2nd and 3rd. Whoever finishes last gets 0, however many played. */
export const POINTS_BY_PLACE: readonly number[] = [4, 3, 2];

/**
 * Points for a finishing place in a game of `players`. Being last earns nothing, so coming 2nd in a
 * two-player game is worth 0 while coming 2nd in a four-player game is worth 3.
 */
export function pointsFor(place: number, players: number): number {
  if (place >= players) return 0;
  return POINTS_BY_PLACE[place - 1] ?? 0;
}
