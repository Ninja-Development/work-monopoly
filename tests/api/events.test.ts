import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/api/server.js';
import { seededRandom } from '../../src/engine/index.js';
import { SqliteGameRepository } from '../../src/store/sqliteGameRepository.js';
import { fixedDice } from '../helpers.js';
import { FAST, NO_CLOCK, joinAs, newGame, registerPlayer, viewGame, world, type Registered } from './helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'monopoly-events-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Rec = { seq: number; at: number; event: { type: string; [k: string]: unknown } };
const feed = async (w: ReturnType<typeof world>, id: string, who: Registered, query = '') =>
  (await w.app.inject({ url: `/api/v1/games/${id}/events${query}`, headers: who.headers })).json() as { events: Rec[]; lastSeq: number };

async function started() {
  const w = world(undefined, 1_000_000, fixedDice(1, 2, 1, 2));
  const id = (await newGame(w.app, FAST)).state.id as string;
  const [ann, bob] = [await registerPlayer(w.app, 'Ann'), await registerPlayer(w.app, 'Bob')];
  await w.join(id, ann);
  await w.join(id, bob);
  const act = (who: Registered, path: string, payload?: object) =>
    w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/actions/${path}`, headers: who.headers, payload });
  return { w, id, ann, bob, act };
}

describe('event feed', () => {
  it('records everything that happens, numbered in order with no gaps', async () => {
    const { w, id, ann, bob, act } = await started();
    await act(ann, 'roll');
    await act(ann, 'decline-property');
    await act(bob, 'auction/bid', { amount: 20 });
    const { events, lastSeq } = await feed(w, id, ann);
    expect(events.map((r) => r.seq)).toEqual(events.map((_, i) => i + 1));
    expect(lastSeq).toBe(events.length);
    expect(events.map((r) => r.event.type).slice(0, 4)).toEqual(['player_joined', 'player_joined', 'game_started', 'dice_rolled']);
    expect(events.every((r) => r.at === 1_000_000)).toBe(true);
    expect(events.find((r) => r.event.type === 'player_joined')!.event).toMatchObject({ playerId: ann.playerId, name: 'Ann' });
    expect(events.some((r) => r.event.type === 'auction_bid')).toBe(true);
    // The state says where the feed is up to
    expect((await viewGame(w.app, id, ann)).state.eventSeq).toBe(lastSeq);
  });

  it('returns exactly the events a request\'s response reported', async () => {
    const { w, id, ann, act } = await started();
    const before = (await feed(w, id, ann)).lastSeq;
    const res = await act(ann, 'roll');
    const { events } = await feed(w, id, ann, `?after=${before}`);
    expect(events.map((r) => r.event)).toEqual(res.json().events);
  });

  it('pages with after and limit, and tells you where to carry on from', async () => {
    const { w, id, ann, act } = await started();
    await act(ann, 'roll');
    const all = await feed(w, id, ann);
    const first = await feed(w, id, ann, '?limit=2');
    expect(first.events.map((r) => r.seq)).toEqual([1, 2]);
    expect(first.lastSeq).toBe(2);
    const rest = await feed(w, id, ann, `?after=${first.lastSeq}&limit=500`);
    expect([...first.events, ...rest.events]).toEqual(all.events);
    // Nothing new: empty, and lastSeq stays where the game is
    const none = await feed(w, id, ann, `?after=${all.lastSeq}`);
    expect(none).toEqual({ events: [], lastSeq: all.lastSeq });
    expect(await feed(w, id, ann, '?after=9999')).toEqual({ events: [], lastSeq: 9999 });
  });

  it('records what happens on timers too, with nobody acting', async () => {
    const w = world();
    const id = (await newGame(w.app, NO_CLOCK)).state.id as string;
    const [ann, bob] = [await registerPlayer(w.app), await registerPlayer(w.app)];
    await w.join(id, ann);
    await w.join(id, bob);
    w.advance(30);
    await w.fireDue();
    const types = (await feed(w, id, ann)).events.map((r) => r.event.type);
    expect(types).toEqual(['player_joined', 'player_joined', 'countdown_changed', 'game_started']);
    const changed = (await feed(w, id, ann)).events[2]!.event;
    expect(changed).toEqual({ type: 'countdown_changed', startsAt: 1_030_000 });
  });

  it('is empty for a new room, and checks the caller and the game', async () => {
    const w = world();
    const id = (await newGame(w.app, NO_CLOCK)).state.id as string;
    const ann = await registerPlayer(w.app);
    expect(await feed(w, id, ann)).toEqual({ events: [], lastSeq: 0 });
    const get = (url: string, headers: Record<string, string> = ann.headers) => w.app.inject({ url, headers });
    expect((await get('/api/v1/games/nope/events')).statusCode).toBe(404);
    expect((await get(`/api/v1/games/${id}/events`, {})).statusCode).toBe(401);
    for (const q of ['?after=-1', '?after=x', '?limit=0', '?limit=501', '?waitSeconds=31', '?after=1.5']) {
      expect((await get(`/api/v1/games/${id}/events${q}`)).statusCode, q).toBe(400);
    }
  });

  it('lets spectators read it, since they can already read the state', async () => {
    const { w, id } = await started();
    const spectator = await registerPlayer(w.app, 'Watcher');
    expect((await feed(w, id, spectator)).events.length).toBeGreaterThan(0);
  });

  it('never repeats or skips a number when many requests change a game at once', async () => {
    const w = world();
    const id = (await newGame(w.app, NO_CLOCK)).state.id as string;
    const players = await Promise.all([...Array(4)].map((_, i) => registerPlayer(w.app, `P${i}`)));
    await Promise.all(players.map((p) => w.join(id, p)));
    const { events } = await feed(w, id, players[0]!);
    expect(events.map((r) => r.seq)).toEqual(events.map((_, i) => i + 1));
    expect(events.filter((r) => r.event.type === 'player_joined')).toHaveLength(4);
    expect(events.filter((r) => r.event.type === 'game_started')).toHaveLength(1);
  });

  it('survives a restart: the history is kept and numbering carries on', async () => {
    const path = join(dir, 'feed.db');
    const one = world(new SqliteGameRepository(path), 1_000_000, fixedDice(1, 2));
    const id = (await newGame(one.app, FAST)).state.id as string;
    const [ann, bob] = [await registerPlayer(one.app, 'Ann'), await registerPlayer(one.app, 'Bob')];
    await one.join(id, ann);
    await one.join(id, bob);
    const before = await feed(one, id, ann);
    await one.app.close();

    const two = world(new SqliteGameRepository(path), 2_000_000, fixedDice(1, 2));
    expect(await feed(two, id, ann)).toEqual(before);
    await two.app.inject({ method: 'POST', url: `/api/v1/games/${id}/actions/roll`, headers: ann.headers });
    const after = await feed(two, id, ann);
    expect(after.events.slice(0, before.events.length)).toEqual(before.events);
    expect(after.events.map((r) => r.seq)).toEqual(after.events.map((_, i) => i + 1));
    expect(after.events.at(-1)!.at).toBe(2_000_000);
    await two.app.close();
  });
});

describe('event feed: long polling', () => {
  it('answers as soon as something happens', async () => {
    const { w, id, ann, bob, act } = await started();
    const seen = (await feed(w, id, ann)).lastSeq;
    const waiting = w.app.inject({ url: `/api/v1/games/${id}/events?after=${seen}&waitSeconds=10`, headers: bob.headers });
    await new Promise((r) => setTimeout(r, 50)); // let the request start waiting
    const t0 = Date.now();
    await act(ann, 'roll');
    const res = (await waiting).json() as { events: Rec[] };
    expect(Date.now() - t0).toBeLessThan(2000); // not the full 10 seconds
    expect(res.events[0]!.event.type).toBe('dice_rolled');
  });

  it('gives up with an empty answer when nothing happens in time', async () => {
    const { w, id, ann } = await started();
    const seen = (await feed(w, id, ann)).lastSeq;
    const t0 = Date.now();
    const res = (await w.app.inject({ url: `/api/v1/games/${id}/events?after=${seen}&waitSeconds=1`, headers: ann.headers })).json();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(900);
    expect(res).toEqual({ events: [], lastSeq: seen });
  });

  it('answers at once if there is already something to report', async () => {
    const { w, id, ann } = await started();
    const t0 = Date.now();
    const res = await feed(w, id, ann, '?after=0&waitSeconds=20');
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(res.events.length).toBeGreaterThan(0);
  });
});

describe('event feed: streaming (SSE)', () => {
  /** Opens the stream on a real port and collects parsed events until `want` have arrived. */
  async function listen() {
    const app = buildApp({ random: fixedDice(1, 2), now: () => 1_000_000 });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    const base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/api/v1`;
    return { app, base };
  }
  async function readEvents(url: string, headers: Record<string, string>, want: number) {
    const abort = new AbortController();
    const res = await fetch(url, { headers, signal: abort.signal });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const got: { id: string; event: string; data: Rec }[] = [];
    while (got.length < want) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (let cut = buffer.indexOf('\n\n'); cut >= 0; cut = buffer.indexOf('\n\n')) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const fields = Object.fromEntries(block.split('\n').filter((l) => !l.startsWith(':') && l.includes(': ')).map((l) => [l.slice(0, l.indexOf(': ')), l.slice(l.indexOf(': ') + 2)]));
        if (fields.data) got.push({ id: fields.id!, event: fields.event!, data: JSON.parse(fields.data) });
      }
    }
    abort.abort();
    return { res, got: got.slice(0, want) };
  }

  it('replays history, then delivers new events live, with ids you can resume from', async () => {
    const { app, base } = await listen();
    try {
      const post = (url: string, who: Registered, payload?: object) =>
        fetch(`${base}${url}`, { method: 'POST', headers: { ...who.headers, 'content-type': 'application/json' }, body: JSON.stringify(payload ?? {}) });
      const reg = async (name: string): Promise<Registered> => {
        const body = (await (await fetch(`${base}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) })).json()) as { token: string; playerId: string };
        return { ...body, name, playerToken: body.token, headers: { authorization: `Bearer ${body.token}` } };
      };
      const [ann, bob] = [await reg('Ann'), await reg('Bob')];
      const game = (await (await post('/games', ann, FAST)).json()) as { state: { id: string } };
      const id = game.state.id;
      await post(`/games/${id}/players`, ann, { piece: 'dog' });
      await post(`/games/${id}/players`, bob, { piece: 'car' }); // history so far: 2 joins + game_started

      // Open the stream, collect the backlog, and then trigger something live while it is open
      const reading = readEvents(`${base}/games/${id}/events/stream`, ann.headers, 4);
      await new Promise((r) => setTimeout(r, 200));
      await post(`/games/${id}/actions/roll`, ann);
      const { res, got } = await reading;
      expect(res.headers.get('content-type')).toBe('text/event-stream');
      expect(got.map((e) => e.event)).toEqual(['player_joined', 'player_joined', 'game_started', 'dice_rolled']);
      expect(got.map((e) => e.id)).toEqual(['1', '2', '3', '4']);
      expect(got[3]!.data).toMatchObject({ seq: 4, at: 1_000_000, event: { type: 'dice_rolled' } });

      // Resuming with Last-Event-ID skips what the client already has
      const resumed = await readEvents(`${base}/games/${id}/events/stream`, { ...ann.headers, 'last-event-id': '3' }, 1);
      expect(resumed.got.map((e) => e.id)).toEqual(['4']);
      const viaQuery = await readEvents(`${base}/games/${id}/events/stream?after=2`, ann.headers, 2);
      expect(viaQuery.got.map((e) => e.id)).toEqual(['3', '4']);

      // Errors are ordinary JSON responses, not streams
      expect((await fetch(`${base}/games/nope/events/stream`, { headers: ann.headers })).status).toBe(404);
      expect((await fetch(`${base}/games/${id}/events/stream`)).status).toBe(401);
    } finally {
      await app.close(); // must not hang on open streams
    }
  });

  it('lets the server shut down while a stream is still open', async () => {
    const { app, base } = await listen();
    const reg = async (name: string) =>
      ((await (await fetch(`${base}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) })).json()) as { token: string }).token;
    const token = await reg('Solo');
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const id = ((await (await fetch(`${base}/games`, { method: 'POST', headers, body: '{}' })).json()) as { state: { id: string } }).state.id;
    const res = await fetch(`${base}/games/${id}/events/stream`, { headers });
    expect(res.status).toBe(200);
    const closing = app.close();
    const outcome = await Promise.race([closing.then(() => 'closed'), new Promise((r) => setTimeout(() => r('hung'), 4000))]);
    expect(outcome).toBe('closed');
    await res.body?.cancel().catch(() => undefined);
  });
});

void joinAs;
void seededRandom;
