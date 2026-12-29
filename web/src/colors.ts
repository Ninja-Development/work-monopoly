import type { ColorGroup } from './types';

export const GROUP_COLORS: Record<ColorGroup, string> = {
  brown: '#8b5a2b',
  light_blue: '#8fd3f4',
  pink: '#e056a0',
  orange: '#f39a2b',
  red: '#d9332b',
  yellow: '#f5d90a',
  green: '#2e9e5b',
  dark_blue: '#1f4fb2',
};

/** One colour per seat, picked to stay apart from each other and readable on the board's pale green. */
export const SEAT_COLORS = ['#e63946', '#2a6fdb', '#f4a100', '#7b3fb8', '#119f8f', '#d6336c', '#5c7a29', '#444444'] as const;

export function seatColor(seat: number): string {
  return SEAT_COLORS[((seat % SEAT_COLORS.length) + SEAT_COLORS.length) % SEAT_COLORS.length]!;
}

const PIECES: Record<string, string> = {
  dog: '🐕', hat: '🎩', car: '🚗', boot: '🥾', ship: '🚢', thimble: '🧵', iron: '🧺', wheelbarrow: '🛒',
  cat: '🐈', horse: '🐎', duck: '🦆', penguin: '🐧',
};

/** The piece's emoji, or its first letter when it has none. */
export function pieceGlyph(token: string): string {
  return PIECES[token.toLowerCase()] ?? (token.trim().charAt(0).toUpperCase() || '?');
}
