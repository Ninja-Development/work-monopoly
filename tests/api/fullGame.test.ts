import { describe, expect, it } from 'vitest';
import { playOverHttp, type J } from './botGame.js';

describe('whole games over HTTP', () => {
  it.each([
    { seed: 101, players: 2 },
    { seed: 102, players: 3 },
    { seed: 103, players: 4 },
  ])('seed $seed, $players players: bots play to a winner using only the API', { timeout: 120_000 }, async ({ seed, players }) => {
    const { final, feed, stats, call, id, players: ps } = await playOverHttp(seed, players);
    // The games must actually exercise the rules, not just roll and end turns.
    expect(stats.auctions).toBeGreaterThan(0);
    expect(stats.trades).toBeGreaterThan(0);
    expect(stats.builds).toBeGreaterThan(0);
    expect(stats.mortgages).toBeGreaterThan(0);
    expect(final.phase).toBe('finished');
    const alive = final.players.filter((p: J) => !p.bankrupt);
    expect(alive).toHaveLength(1);
    expect(final.winnerId).toBe(alive[0].id);

    // The leaderboard has exactly the points the final placements say, one row per player.
    const points = Object.fromEntries(final.placements.map((p: J) => [p.playerId, p.points]));
    expect(final.placements.map((p: J) => p.place)).toEqual(ps.map((_: unknown, i: number) => i + 1));
    expect(final.placements.at(-1).points).toBe(0);
    expect(final.placements[0].playerId).toBe(final.winnerId);
    const lb = (await call(ps[0]!, 'GET', '/leaderboard')).body;
    expect(lb.total).toBe(players);
    for (const e of lb.entries) expect(e).toMatchObject({ points: points[e.playerId], games: 1, wins: e.playerId === final.winnerId ? 1 : 0 });

    // The event feed is complete and ends with the win.
    expect(feed.map((r: J) => r.seq)).toEqual(feed.map((_: J, i: number) => i + 1));
    expect(final.eventSeq).toBe(feed.length);
    expect(feed.at(-1).event).toMatchObject({ type: 'game_over', winnerId: final.winnerId });

    // Nothing more can be done once it is over, and everyone is free to join another game.
    for (const p of ps) {
      const late = await call(p, 'POST', `/games/${id}/actions/roll`);
      expect(late.status).toBe(422);
      expect(late.body.error.code).toBe('INVALID_PHASE');
    }
    expect((await call(ps[0]!, 'GET', '/me')).body.currentGameId ?? null).toBeNull();
  });

  it('a player can leave mid-game through the two-step confirmation and the game still finishes', { timeout: 120_000 }, async () => {
    const { final, stats } = await playOverHttp(104, 3, { leaveAtStep: 60 });
    expect(stats.left).toBe(true);
    expect(final.players.filter((p: J) => p.left)).toHaveLength(1);
    expect(final.phase).toBe('finished');
  });
});
