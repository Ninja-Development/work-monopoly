/** Where each of the 40 spaces sits on the 11 x 11 grid of the board. Go is the bottom-right corner and play runs clockwise. */
export interface Cell {
  row: number;
  col: number;
  /** Which edge the space is on, so its label can face the middle of the board. */
  side: 'bottom' | 'left' | 'top' | 'right';
  corner: boolean;
}

export function cellOf(index: number): Cell {
  const i = ((index % 40) + 40) % 40;
  if (i === 0) return { row: 11, col: 11, side: 'bottom', corner: true };
  if (i < 10) return { row: 11, col: 11 - i, side: 'bottom', corner: false };
  if (i === 10) return { row: 11, col: 1, side: 'bottom', corner: true };
  if (i < 20) return { row: 11 - (i - 10), col: 1, side: 'left', corner: false };
  if (i === 20) return { row: 1, col: 1, side: 'top', corner: true };
  if (i < 30) return { row: 1, col: 1 + (i - 20), side: 'top', corner: false };
  if (i === 30) return { row: 1, col: 11, side: 'top', corner: true };
  return { row: 1 + (i - 30), col: 11, side: 'right', corner: false };
}
