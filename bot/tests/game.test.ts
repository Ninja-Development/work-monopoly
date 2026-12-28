import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { playGame } from '../src/bot.js';
import { EngineClient } from '../src/client.js';
import { startEngine } from './engine.js';

let engine: Awaited<ReturnType<typeof startEngine>>;
beforeAll(async () => {
  engine = await startEngine(4300 + Math.floor(Math.random() * 500));
}, 60_000);
afterAll(async () => engine?.stop());

/** Registers `n` clients, puts them in one new game (the last to join fills the room, which starts it). */
async function seat(n: number, options: Record<string, unknown> = {}) {
  const pieces = ['dog', 'car', 'hat', 'boot'];
  const clients = Array.from({ length: n }, () => new EngineClient(engine.url));
  const ids: string[] = [];
  for (const [i, c] of clients.entries()) ids.push((await c.register(`P${i}-${Math.random().toString(36).slice(2, 8)}`)).playerId);
  const game = await clients[0]!.createGame({ maxPlayers: n, ...options });
  for (const [i, c] of clients.entries()) await c.join(game.state.id, pieces[i]!);
  return { clients, ids, gameId: game.state.id };
}

describe('bots against the real engine', () => {
  it('four bots play a long game and the engine never refuses a move', { timeout: 120_000 }, async () => {
    const { clients, ids, gameId } = await seat(4, { startingCash: 150 });
    // Greedy buying can leave nobody with a full colour set, and a game like that never ends, so the
    // test plays a fixed number of moves in total and stops. If the game does end, that is checked too.
    const stop = new AbortController();
    let total = 0;
    let bids = 0;
    const count = (move: string) => {
      if (move.startsWith('bid')) bids++;
      if (++total >= 1500) stop.abort();
    };
    const runs = await Promise.all(clients.map((c, i) => playGame(c, gameId, ids[i]!, { signal: stop.signal, log: count })));

    // Every move the bot picked was legal. The one honest exception is a game that ended under it: two players
    // can be in debt at once, and when one goes bankrupt and ends the game the other's move arrives too late.
    const gameEnded = /game is over|not in progress/;
    for (const { stats } of runs) expect(stats.refusals.filter((r) => !gameEnded.test(r))).toEqual([]);
    expect(total).toBeGreaterThan(200); // a real game was played (some finish well before the cap)
    expect(bids).toBeGreaterThan(0); // the bots really bid in auctions, and the engine accepted every bid
    const view = await clients[0]!.game(gameId);
    expect(view.state.eventSeq).toBeGreaterThan(200);
    expect(view.state.players.some((p) => p.cash !== 150)).toBe(true); // money really moved

    if (view.state.phase === 'finished') {
      expect(view.state.placements.map((p) => p.points)).toEqual([4, 3, 2, 0]);
      expect((await clients[0]!.leaderboard()).total).toBeGreaterThanOrEqual(4);
    }
  });

  it('sees the game end under it, and reports its own place', { timeout: 60_000 }, async () => {
    const { clients, ids, gameId } = await seat(2);
    // The bot goes first. Once it has ended its turn it is idle, waiting; only then does the other player
    // walk away, which leaves the bot as the only one standing and ends the game under it.
    let leaving: Promise<unknown> | null = null;
    const log = (move: string) => {
      if (move === 'end_turn') leaving ??= clients[1]!.leave(gameId);
    };
    const { view, stats } = await playGame(clients[0]!, gameId, ids[0]!, { log });
    await leaving;

    expect(stats.rejected).toBe(0);
    expect(view.state.phase).toBe('finished');
    expect(view.state.winnerId).toBe(ids[0]);
    expect(view.state.placements).toMatchObject([
      { playerId: ids[0], place: 1, points: 4 },
      { playerId: ids[1], place: 2, points: 0 },
    ]);
    expect((await clients[0]!.leaderboard()).you).toMatchObject({ points: 4, games: 1, wins: 1 });
  });
});
