import { describe, expect, it } from 'vitest';
import { nextGame } from '../src/nextGame';
import type { GameSummary } from '../src/types';

const game = (id: string): GameSummary => ({ id, phase: 'awaiting_roll', currentPlayerId: 'p', eventSeq: 1, sandbox: false, players: [] });

describe('nextGame', () => {
  it('opens a live game when nothing is being watched', () => {
    expect(nextGame(null, false, [game('a')])).toBe('a');
    expect(nextGame(null, false, [])).toBeNull();
  });
  it('stays on a game until it is done with, even when others are live', () => {
    expect(nextGame('a', false, [game('a'), game('b')])).toBeNull();
    expect(nextGame('a', false, [game('b')])).toBeNull();
  });
  it('moves to another game once done, skipping the finished one if the list still has it', () => {
    expect(nextGame('a', true, [game('a'), game('b')], () => 0)).toBe('b');
  });
  it('waits when there is no other game, then takes the one that starts', () => {
    expect(nextGame('a', true, [])).toBeNull();
    expect(nextGame('a', true, [game('a')])).toBeNull();
    expect(nextGame('a', true, [game('c')])).toBe('c');
  });
});
