import { describe, expect, it } from 'vitest';
import { cellOf } from '../src/layout';
import { pathBetween } from '../src/walk';

describe('board layout', () => {
  it('puts the corners where a Monopoly board has them, with play running clockwise from Go', () => {
    expect(cellOf(0)).toMatchObject({ row: 11, col: 11, corner: true });
    expect(cellOf(10)).toMatchObject({ row: 11, col: 1, corner: true });
    expect(cellOf(20)).toMatchObject({ row: 1, col: 1, corner: true });
    expect(cellOf(30)).toMatchObject({ row: 1, col: 11, corner: true });
    expect(cellOf(1)).toMatchObject({ row: 11, col: 10, side: 'bottom' });
    expect(cellOf(11)).toMatchObject({ row: 10, col: 1, side: 'left' });
    expect(cellOf(21)).toMatchObject({ row: 1, col: 2, side: 'top' });
    expect(cellOf(31)).toMatchObject({ row: 2, col: 11, side: 'right' });
    expect(cellOf(39)).toMatchObject({ row: 10, col: 11 });
  });

  it('gives all 40 spaces their own cell, and only the edge cells', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const { row, col } = cellOf(i);
      expect(row === 1 || row === 11 || col === 1 || col === 11, `space ${i}`).toBe(true);
      seen.add(`${row},${col}`);
    }
    expect(seen.size).toBe(40);
  });

  it('keeps neighbouring spaces in neighbouring cells', () => {
    for (let i = 0; i < 40; i++) {
      const a = cellOf(i);
      const b = cellOf(i + 1);
      expect(Math.abs(a.row - b.row) + Math.abs(a.col - b.col), `${i} to ${i + 1}`).toBe(1);
    }
  });
});

describe('token movement', () => {
  it('walks forward one space at a time', () => {
    expect(pathBetween(3, 7)).toEqual([4, 5, 6, 7]);
  });
  it('walks across Go', () => {
    expect(pathBetween(38, 3)).toEqual([39, 0, 1, 2, 3]);
  });
  it('does not move when the token has not', () => {
    expect(pathBetween(5, 5)).toEqual([]);
  });
  it('jumps when the move is not a dice roll: Go To Jail, or a card sending it back', () => {
    expect(pathBetween(30, 10)).toEqual([10]);
    expect(pathBetween(7, 4)).toEqual([4]);
    expect(pathBetween(22, 39)).toEqual([39]);
  });
});
