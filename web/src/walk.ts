/** How many steps a token will walk before it is shown jumping instead (a dice roll plus a little). */
export const MAX_WALK = 12;

/**
 * The spaces a token steps through to get from one space to another, not counting where it starts.
 * Forward moves of a dice roll's length are walked; anything else (Go To Jail, a card that sends the
 * token back or across the board) is a jump straight to the end.
 */
export function pathBetween(from: number, to: number): number[] {
  if (from === to) return [];
  const distance = (to - from + 40) % 40;
  if (distance > MAX_WALK) return [to];
  return Array.from({ length: distance }, (_, k) => (from + k + 1) % 40);
}
