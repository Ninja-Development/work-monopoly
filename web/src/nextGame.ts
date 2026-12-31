import { pickRandom } from './GameList';
import type { GameSummary } from './types';

/** How long a finished game stays on screen, so the result can be read before the page moves on. */
export const RESULT_MS = 10_000;

/**
 * Which game the page should move to by itself, or null to stay. It moves when nothing is being watched, or when
 * the watched game is done with. The one just watched is skipped: the live list can lag a few seconds behind.
 */
export function nextGame(watching: string | null, done: boolean, games: GameSummary[], random: () => number = Math.random): string | null {
  if (watching && !done) return null;
  return pickRandom(games.filter((g) => g.id !== watching), random)?.id ?? null;
}
