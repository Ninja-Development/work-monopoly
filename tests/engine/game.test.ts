import { describe, expect, it } from 'vitest';
import { addPlayer, applyAction, availableActions, createGame, EngineError, seededRandom } from '../../src/engine/index.js';

import { TABLE } from '../helpers.js';
function twoPlayerGame() {
  let state = createGame(TABLE, 'g1');
  const a = addPlayer(state, 'Ann', 'dog');
  const b = addPlayer(a.state, 'Bob', 'car');
  return { state: b.state, ann: a.player.id, bob: b.player.id };
}

describe('engine', () => {
  it('gives players starting cash', () => {
    const { state } = twoPlayerGame();
    expect(state.players.every((p) => p.cash === 1500)).toBe(true);
  });

  it('needs two players to start', () => {
    const { state: s } = addPlayer(createGame(TABLE), 'Solo', 'dog');
    expect(availableActions(s, s.players[0]!.id)).toEqual(['leave_game']); // nothing to start yet, but they may leave
  });

  it('rolls deterministically with a seeded source and moves the token', () => {
    const { state, ann } = twoPlayerGame();
    const started = applyAction(state, ann, { type: 'start_game' }, seededRandom(7)).state;
    const r1 = applyAction(started, ann, { type: 'roll_dice' }, seededRandom(42));
    const r2 = applyAction(started, ann, { type: 'roll_dice' }, seededRandom(42));
    expect(r1).toEqual(r2);
    expect(r1.state.phase).toBe('awaiting_end_turn');
  });

  it('rejects actions out of turn with NOT_YOUR_TURN', () => {
    const { state, ann, bob } = twoPlayerGame();
    const started = applyAction(state, ann, { type: 'start_game' }).state;
    expect(() => applyAction(started, bob, { type: 'roll_dice' })).toThrowError(EngineError);
    try {
      applyAction(started, bob, { type: 'roll_dice' });
    } catch (e) {
      expect((e as EngineError).code).toBe('NOT_YOUR_TURN');
    }
  });
});
