import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LeaderboardTable, perGame, winRate } from '../src/Leaderboard';
import { parseRoute } from '../src/route';
import type { Leaderboard } from '../src/types';

const entry = (rank: number, name: string, points: number, wins: number, games: number) => ({ rank, playerId: `id-${name}`, name, points, wins, games });
const html = (board: Leaderboard, offset = 0, meId?: string) => renderToStaticMarkup(<LeaderboardTable board={board} offset={offset} meId={meId} />);

describe('leaderboard figures', () => {
  it('works out points per game and win rate, and survives no games', () => {
    expect(perGame(10, 4)).toBe('2.5');
    expect(perGame(0, 0)).toBe('–');
    expect(winRate(1, 3)).toBe('33%');
    expect(winRate(0, 0)).toBe('–');
  });
});

describe('LeaderboardTable', () => {
  it('shows the engine rank, so players level on points share one', () => {
    const out = html({ total: 3, you: null, entries: [entry(1, 'Ann', 12, 3, 4), entry(2, 'Bo', 8, 1, 4), entry(2, 'Cy', 8, 1, 4)] });
    expect(out.match(/class="rank"/g)).toHaveLength(3);
    expect(out).toMatch(/>2<\/td><td class="who">Bo/);
    expect(out).toMatch(/>2<\/td><td class="who">Cy/);
    expect(out).toContain('podium p1');
  });
  it('escapes a name rather than treating it as markup', () => {
    const out = html({ total: 1, you: null, entries: [entry(1, '<b>x</b>', 4, 1, 1)] });
    expect(out).toContain('&lt;b&gt;x&lt;/b&gt;');
  });
  it('says so when nobody has finished a game', () => {
    expect(html({ total: 0, you: null, entries: [] })).toContain('No tournament game has been finished yet');
  });
});

describe('route', () => {
  it('knows the leaderboard', () => {
    expect(parseRoute('#/leaderboard')).toEqual({ page: 'leaderboard' });
    expect(parseRoute('#/leaderboards')).toEqual({ page: 'game', id: null });
  });
});
