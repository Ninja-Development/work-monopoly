import { describe, expect, it } from 'vitest';
import { GROUPS, PROPERTIES } from '../src/board.js';

/**
 * The bot keeps its own copy of the board and never imports the engine when it runs. This test, and only
 * this test, reads the engine's board so that a change to the board cannot silently leave the bot out of date.
 */
describe("the bot's board matches the engine's", () => {
  it('has the same ownable spaces, prices and colour groups', async () => {
    const { BOARD } = await import('../../src/engine/data/board.js');
    const expected: Record<number, { group: string; price: number }> = {};
    for (const space of BOARD) {
      if (space.kind === 'street') expected[space.index] = { group: space.group, price: space.price };
      else if (space.kind === 'railroad' || space.kind === 'utility') expected[space.index] = { group: space.kind, price: space.price };
    }
    expect(PROPERTIES).toEqual(expected);
  });

  it('lists each group once, with the whole group in it', () => {
    expect(Object.values(GROUPS).flat().sort((a, b) => a - b)).toEqual(Object.keys(PROPERTIES).map(Number).sort((a, b) => a - b));
    expect(GROUPS.brown).toEqual([1, 3]);
    expect(GROUPS.railroad).toEqual([5, 15, 25, 35]);
    expect(GROUPS.utility).toEqual([12, 28]);
    expect(GROUPS.dark_blue).toEqual([37, 39]);
  });
});
