import { describe, expect, it } from 'vitest';
import { BOARD } from '../src/boardData';

/** The page's copy of the board must be the engine's board. (Test-only import: the page itself never touches the engine.) */
describe('the page keeps the engine board', () => {
  it('matches the engine space for space', async () => {
    const engine = (await import('../../src/engine/data/board.js')).BOARD;
    expect(BOARD).toHaveLength(40);
    for (const theirs of engine) {
      const mine = BOARD[theirs.index]!;
      expect(mine, `space ${theirs.index}`).toMatchObject({ index: theirs.index, kind: theirs.kind, name: theirs.name });
      if ('price' in theirs) expect(mine).toMatchObject({ price: theirs.price });
      if (theirs.kind === 'street') expect(mine).toMatchObject({ group: theirs.group });
      if (theirs.kind === 'tax') expect(mine).toMatchObject({ amount: theirs.amount });
    }
  });
});
