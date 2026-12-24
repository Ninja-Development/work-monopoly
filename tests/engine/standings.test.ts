import { describe, expect, it } from 'vitest';
import { applyAction, pointsFor, POINTS_BY_PLACE, type Action, type GameState } from '../../src/engine/index.js';
import { finalPlacements } from '../../src/engine/rules/standings.js';
import { fixedDice, startedGameN } from '../helpers.js';

const act = (s: GameState, id: string, a: Action) => applyAction(s, id, a, fixedDice());
const leave = (s: GameState, id: string) => act(s, id, { type: 'leave_game' });

describe('leaderboard points', () => {
  it('pays 4, 3 and 2 for the first three places and nothing for last', () => {
    expect(POINTS_BY_PLACE).toEqual([4, 3, 2]);
    expect([1, 2, 3, 4].map((place) => pointsFor(place, 4))).toEqual([4, 3, 2, 0]);
    expect([1, 2, 3].map((place) => pointsFor(place, 3))).toEqual([4, 3, 0]);
    expect([1, 2].map((place) => pointsFor(place, 2))).toEqual([4, 0]);
  });

  it('is 0 for last whatever the number of players, so a 2nd place in a two-player game is worth nothing', () => {
    expect(pointsFor(2, 2)).toBe(0);
    expect(pointsFor(2, 3)).toBe(3);
  });
});

describe('final places', () => {
  it('ranks players by how late they went out, with the survivor first', () => {
    const { state, ids } = startedGameN(4);
    const [a, b, c, d] = ids as [string, string, string, string];
    expect(state.placements).toEqual([]); // nothing until the game is over
    let s = leave(state, c).state; // out first
    s = leave(s, a).state;
    expect(s.eliminated).toEqual([c, a]);
    const r = leave(s, d); // out last of the three, so 2nd
    expect(r.state.phase).toBe('finished');
    expect(r.state.winnerId).toBe(b);
    expect(r.state.placements.map((p) => [p.playerId, p.place, p.points])).toEqual([
      [b, 1, 4],
      [d, 2, 3],
      [a, 3, 2],
      [c, 4, 0],
    ]);
    expect(r.events.at(-1)).toEqual({ type: 'game_over', winnerId: b, placements: r.state.placements });
  });

  it('gives last place 0 in a three-player game, and names each player', () => {
    const { state, ids } = startedGameN(3);
    const [a, b, c] = ids as [string, string, string];
    const r = leave(leave(state, a).state, c);
    expect(r.state.placements).toEqual([
      { playerId: b, name: 'P1', place: 1, points: 4 },
      { playerId: c, name: 'P2', place: 2, points: 3 },
      { playerId: a, name: 'P0', place: 3, points: 0 },
    ]);
  });

  it('counts only the players who were seated when the game started', () => {
    const { state, ids } = startedGameN(2);
    const r = leave(state, ids[0]!);
    expect(r.state.placements).toHaveLength(2);
    expect(r.state.placements.map((p) => p.points)).toEqual([4, 0]);
  });

  it('copes with a game saved before the order was recorded: the unknown casualties go first, in seat order', () => {
    const { state, ids } = startedGameN(3);
    const [a, b, c] = ids as [string, string, string];
    const old = {
      ...state,
      players: state.players.map((p) => (p.id === c || p.id === a ? { ...p, bankrupt: true } : p)),
    } as GameState;
    delete (old as Partial<GameState>).eliminated;
    expect(finalPlacements(old, b).map((p) => p.playerId)).toEqual([b, c, a]);
  });
});
