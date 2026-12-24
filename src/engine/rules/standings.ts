import { pointsFor } from '../data/points.js';
import type { GameState, Placement } from '../types.js';

/**
 * Final places, 1st to last. The survivor wins; everyone else is ranked by how late they went out
 * (the last to be eliminated is 2nd, the first is last). A player who left or timed out is
 * eliminated like one who went bankrupt, so walking away from a game never beats losing it later.
 */
export function finalPlacements(state: GameState, winnerId: string): Placement[] {
  // Games saved before the order was recorded have no `eliminated`; their unknown casualties go first, in seat order.
  const recorded = state.eliminated ?? [];
  const unknown = state.players.filter((p) => p.bankrupt && !recorded.includes(p.id)).map((p) => p.id);
  const outFirstToLast = [...unknown, ...recorded];
  const order = [winnerId, ...outFirstToLast.reverse()];
  const names = new Map(state.players.map((p) => [p.id, p.name]));
  return order.map((playerId, i) => ({
    playerId,
    name: names.get(playerId) ?? '',
    place: i + 1,
    points: pointsFor(i + 1, order.length),
  }));
}
