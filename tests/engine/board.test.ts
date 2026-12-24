import { describe, expect, it } from 'vitest';
import { BOARD, isOwnable, mortgageValue, spacesInGroup } from '../../src/engine/data/board.js';

describe('board data', () => {
  it('has 40 spaces with matching indices', () => {
    expect(BOARD).toHaveLength(40);
    BOARD.forEach((s, i) => expect(s.index).toBe(i));
  });

  it('has the standard counts of each space kind', () => {
    const count = (k: string) => BOARD.filter((s) => s.kind === k).length;
    expect(count('street')).toBe(22);
    expect(count('railroad')).toBe(4);
    expect(count('utility')).toBe(2);
    expect(count('chance')).toBe(3);
    expect(count('community_chest')).toBe(3);
    expect(count('tax')).toBe(2);
  });

  it('has colour groups of the right size', () => {
    expect(spacesInGroup('brown')).toHaveLength(2);
    expect(spacesInGroup('dark_blue')).toHaveLength(2);
    for (const g of ['light_blue', 'pink', 'orange', 'red', 'yellow', 'green'] as const) {
      expect(spacesInGroup(g)).toHaveLength(3);
    }
  });

  it('has the expected total property value and whole-dollar mortgages', () => {
    const ownable = BOARD.filter(isOwnable);
    expect(ownable.reduce((n, s) => n + s.price, 0)).toBe(5690) // streets 4590 + railroads 800 + utilities 300;
    ownable.forEach((s) => expect(Number.isInteger(mortgageValue(s))).toBe(true));
  });

  it('has rents that rise with each building level', () => {
    for (const s of BOARD) {
      if (s.kind !== 'street') continue;
      for (let i = 1; i < 6; i++) expect(s.rents[i]!).toBeGreaterThan(s.rents[i - 1]!);
    }
  });
});
