import { buildApp, type AppDeps } from '../../src/api/server.js';
import { seededRandom, type RandomSource } from '../../src/engine/index.js';
import { InMemoryGameRepository, type GameRepository } from '../../src/store/gameRepository.js';
import type { RetentionPolicy } from '../../src/store/retention.js';

type App = ReturnType<typeof buildApp>;
let counter = 0;

export interface Registered {
  playerId: string;
  name: string;
  /** The secret credential. Also exposed as `playerToken` so older call sites read naturally. */
  token: string;
  playerToken: string;
  headers: { authorization: string };
}

/** Registers a player; the name is made unique unless given. */
export async function registerPlayer(app: App, name = `Player${++counter}`): Promise<Registered> {
  const res = await app.inject({ method: 'POST', url: '/api/v1/register', payload: { name } });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.body}`);
  const body = res.json();
  return { ...body, playerToken: body.token, headers: { authorization: `Bearer ${body.token}` } };
}

/** A room that starts the moment its second player joins (no 30-second wait). */
/** No time limits on turns, so tests about other things aren't disturbed by the clock. */
export const NO_CLOCK = { turnSeconds: 0, debtSeconds: 0, rollOffForFirstTurn: false } as const;
export const FAST = { startCountdownSeconds: 0, maxPlayers: 2, ...NO_CLOCK } as const;

/** Creates a game as a throwaway registered host (who does not join it). Returns the response body. */
export async function newGame(app: App, options: object = {}) {
  const host = await registerPlayer(app);
  const res = await app.inject({ method: 'POST', url: '/api/v1/games', headers: host.headers, payload: options });
  return res.json();
}

/** Registers a player and joins them to the game. */
export async function joinAs(app: App, gameId: string, name: string, piece: string): Promise<Registered> {
  const who = await registerPlayer(app, name);
  const res = await app.inject({ method: 'POST', url: `/api/v1/games/${gameId}/players`, headers: who.headers, payload: { piece } });
  if (res.statusCode !== 201) throw new Error(`join failed: ${res.body}`);
  return who;
}

/** GET a game as a registered observer. */
export async function viewGame(app: App, gameId: string, who: Registered) {
  return (await app.inject({ url: `/api/v1/games/${gameId}`, headers: who.headers })).json();
}

/** An app whose clock and timers the test controls. */
export function world(
  repoOrMake: GameRepository | ((now: () => number) => GameRepository) = new InMemoryGameRepository(),
  startAt = 1_000_000,
  random: RandomSource = seededRandom(2),
  retention?: RetentionPolicy,
  extra: Partial<AppDeps> = {},
) {
  let clock = startAt;
  const repo = typeof repoOrMake === 'function' ? repoOrMake(() => clock) : repoOrMake;
  const timers: { fn: () => void; at: number; cancelled: boolean }[] = [];
  const app = buildApp({
    repo,
    random,
    now: () => clock,
    retention,
    ...extra,
    schedule: (fn, ms) => {
      const t = { fn, at: clock + ms, cancelled: false };
      timers.push(t);
      return () => (t.cancelled = true);
    },
  });
  const live = () => timers.filter((t) => !t.cancelled);
  return {
    app,
    repo,
    now: () => clock,
    advance: (seconds: number) => (clock += seconds * 1000),
    /** Runs every timer that is due, like the real clock would. */
    fireDue: async () => {
      for (const t of live()) if (t.at <= clock) { t.cancelled = true; t.fn(); }
      await new Promise((r) => setImmediate(r));
    },
    liveTimers: () => live().map((t) => t.at - clock),
    join: async (gameId: string, who: Registered, piece = 'dog') =>
      app.inject({ method: 'POST', url: `/api/v1/games/${gameId}/players`, headers: who.headers, payload: { piece } }),
  };
}
