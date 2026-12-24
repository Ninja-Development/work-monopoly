import { describe, expect, it } from 'vitest';
import { InMemoryGameRepository } from '../../src/store/gameRepository.js';
import { DEFAULT_RETENTION } from '../../src/store/retention.js';
import { NO_CLOCK, newGame, registerPlayer, viewGame, world, type Registered } from './helpers.js';

const HOUR_S = 3600;
const DAY_S = 24 * HOUR_S;

/** A server with the default retention policy and a clock the test moves; the sweep timer fires hourly. */
function server() {
  const w = world((now) => new InMemoryGameRepository(now), 1_000_000_000_000, undefined, DEFAULT_RETENTION);
  /** Moves time forward an hour at a time, letting timers fire as they would. */
  const pass = async (seconds: number) => {
    for (let s = 0; s < seconds; s += HOUR_S) {
      w.advance(Math.min(HOUR_S, seconds - s));
      await w.fireDue();
    }
  };
  return { w, pass };
}

const get = (w: ReturnType<typeof world>, who: Registered, path: string) => w.app.inject({ url: `/api/v1${path}`, headers: who.headers });

describe('retention in the running server', () => {
  it('sweeps when it starts and then every hour; with no policy it never does', async () => {
    const { w } = server();
    await w.app.ready();
    expect(w.liveTimers()).toEqual([HOUR_S * 1000]);
    await w.app.close();
    expect(w.liveTimers()).toEqual([]); // shutting down stops it

    const plain = world();
    await plain.app.ready();
    expect(plain.liveTimers()).toEqual([]);
  });

  it('deletes a room nobody has touched for a day, and frees the player who was seated in it', async () => {
    const { w, pass } = server();
    const ann = await registerPlayer(w.app, 'Ann');
    const id = (await newGame(w.app)).state.id as string;
    expect((await w.join(id, ann)).statusCode).toBe(201);
    expect((await get(w, ann, '/me')).json().activeGameId).toBe(id);

    await pass(23 * HOUR_S);
    expect((await get(w, ann, `/games/${id}`)).statusCode).toBe(200); // not yet
    await pass(2 * HOUR_S);
    const gone = await get(w, ann, `/games/${id}`);
    expect(gone.statusCode).toBe(404);
    expect(gone.json().error.code).toBe('GAME_NOT_FOUND');
    expect((await get(w, ann, '/me')).json().activeGameId).toBeNull();
    const another = (await newGame(w.app)).state.id as string;
    expect((await w.join(another, ann)).statusCode).toBe(201); // free to play again
  });

  it('a room somebody keeps joining is not abandoned', async () => {
    const { w, pass } = server();
    const [ann, bob] = [await registerPlayer(w.app, 'Ann'), await registerPlayer(w.app, 'Bob')];
    const id = (await newGame(w.app, { maxPlayers: 4 })).state.id as string;
    await w.join(id, ann);
    await pass(20 * HOUR_S);
    await w.join(id, bob); // a change: the day starts again (and the countdown too)
    await pass(10 * HOUR_S);
    expect((await get(w, bob, `/games/${id}`)).statusCode).toBe(200);
  });

  it('trims a finished game\'s events after a week and removes the game after a month', async () => {
    const { w, pass } = server();
    const [ann, bob] = [await registerPlayer(w.app, 'Ann'), await registerPlayer(w.app, 'Bob')];
    const id = (await newGame(w.app, { startCountdownSeconds: 0, maxPlayers: 2, ...NO_CLOCK })).state.id as string;
    await w.join(id, ann);
    await w.join(id, bob);
    const ask = await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave`, headers: ann.headers });
    const left = await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave/confirm`, headers: ann.headers, payload: { confirmationCode: ask.json().confirmationCode } });
    expect(left.json().state.phase).toBe('finished');
    const seq = left.json().state.eventSeq as number;
    expect(seq).toBeGreaterThan(3);
    const events = async () => (await get(w, bob, `/games/${id}/events?after=0&limit=500`)).json();
    expect((await events()).events).toHaveLength(seq);

    await pass(6 * DAY_S);
    expect((await events()).events).toHaveLength(seq); // still within the week
    await pass(2 * DAY_S);
    const trimmed = await events();
    expect(trimmed.events).toEqual([]); // the history is gone...
    expect(trimmed.lastSeq).toBe(seq); // ...but a client still learns where the feed ends
    const view = await viewGame(w.app, id, bob);
    expect(view.state).toMatchObject({ phase: 'finished', eventSeq: seq }); // ...and the game itself stays

    await pass(23 * DAY_S);
    expect((await get(w, bob, `/games/${id}`)).statusCode).toBe(404);
  });
});
