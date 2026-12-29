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

/** Every move that matters in the logs below, counted as the bots make them. */
interface Tally {
  moves: number;
  bids: number;
  proposed: number;
  accepted: number;
}

/** Plays four bots in one game to the end (or to a safety cap, which fails the test) and says how it went. */
async function playFourBots(options: Record<string, unknown>) {
  const { clients, ids, gameId } = await seat(4, options);
  const stop = new AbortController();
  const tally: Tally = { moves: 0, bids: 0, proposed: 0, accepted: 0 };
  const log = (move: string) => {
    tally.moves++;
    if (move.startsWith('bid')) tally.bids++;
    if (move.startsWith('propose_trade')) tally.proposed++;
    if (move.startsWith('accept_trade')) tally.accepted++;
    if (tally.moves >= 8000) stop.abort(); // a game that has not ended by now is stuck
  };
  const runs = await Promise.all(clients.map((c, i) => playGame(c, gameId, ids[i]!, { signal: stop.signal, log })));

  // Every move the bot picked was legal. The one honest exception is a game that ended under it: two players
  // can be in debt at once, and when one goes bankrupt and ends the game the other's move arrives too late.
  const gameEnded = /game is over|not in progress/;
  for (const { stats } of runs) expect(stats.refusals.filter((r) => !gameEnded.test(r)).join(' | ')).toBe('');
  return { clients, gameId, tally, view: await clients[0]!.game(gameId) };
}

describe('bots against the real engine', () => {
  it('four bots play a whole game under the standard rules, trading as they go, and it ends', { timeout: 120_000 }, async () => {
    const { clients, tally, view } = await playFourBots({});

    expect(view.state.phase).toBe('finished'); // without trading, games stalled with every colour group split
    expect(tally.accepted).toBeGreaterThan(0); // and the trades were real: proposed, then accepted by another bot
    expect(tally.proposed).toBeGreaterThanOrEqual(tally.accepted);
    expect(view.state.placements.map((p) => p.place)).toEqual([1, 2, 3, 4]);
    expect(view.state.placements.map((p) => p.points)).toEqual([4, 3, 2, 0]);
    expect(view.state.placements[0]!.playerId).toBe(view.state.winnerId);

    // The points landed on the leaderboard, one row per bot.
    const board = await clients[0]!.leaderboard();
    expect(board.total).toBe(4);
    for (const p of view.state.placements) expect(board.entries.find((e) => e.playerId === p.playerId)).toMatchObject({ points: p.points, games: 1 });
  });

  it('bids in auctions with a smaller purse (more properties go to auction), and the engine accepts every bid', { timeout: 120_000 }, async () => {
    const { tally, view } = await playFourBots({ startingCash: 400 });
    expect(view.state.phase).toBe('finished');
    expect(tally.bids).toBeGreaterThan(0);
  });

  it('sees the game end under it, and reports its own place', { timeout: 60_000 }, async () => {
    // No roll-off: this test needs the bot (the first to join) to take the first turn.
    const { clients, ids, gameId } = await seat(2, { rollOffForFirstTurn: false });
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
