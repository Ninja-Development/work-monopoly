import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SqliteGameRepository } from '../../src/store/sqliteGameRepository.js';
import { NO_CLOCK, newGame, registerPlayer, viewGame, world, type Registered } from './helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'monopoly-rooms-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('rooms: the start countdown', () => {
  it('waits for a second player, with no countdown', async () => {
    const w = world();
    const id = (await newGame(w.app)).state.id as string;
    const ann = await registerPlayer(w.app);
    const joined = await w.join(id, ann);
    expect(joined.json().state).toMatchObject({ phase: 'lobby', startsAt: null });
    expect(w.liveTimers()).toEqual([]);
    w.advance(3600);
    expect((await viewGame(w.app, id, ann)).state.phase).toBe('lobby'); // an hour later, still waiting
  });

  it('starts 30 seconds after the second player joins', async () => {
    const w = world();
    const id = (await newGame(w.app)).state.id as string;
    const [ann, bob] = [await registerPlayer(w.app), await registerPlayer(w.app)];
    await w.join(id, ann);
    const second = await w.join(id, bob);
    expect(second.json().state).toMatchObject({ phase: 'lobby', startsAt: w.now() + 30_000 });
    expect(w.liveTimers()).toEqual([30_000]);

    w.advance(29);
    await w.fireDue();
    expect((await viewGame(w.app, id, ann)).state.phase).toBe('lobby'); // not yet
    w.advance(1);
    await w.fireDue();
    const view = await viewGame(w.app, id, ann);
    expect(view.state).toMatchObject({ phase: 'awaiting_roll', startsAt: null });
    expect(view.state.players).toHaveLength(2);
    expect(w.liveTimers()).toEqual([60_000]); // only the first player's turn clock is left
  });

  it('waits a fresh 30 seconds when a third player joins in that time', async () => {
    const w = world();
    const id = (await newGame(w.app)).state.id as string;
    const [ann, bob, cy] = await Promise.all([1, 2, 3].map(() => registerPlayer(w.app)));
    await w.join(id, ann!);
    await w.join(id, bob!);
    w.advance(20);
    const third = await w.join(id, cy!);
    expect(third.json().state).toMatchObject({ phase: 'lobby', startsAt: w.now() + 30_000 });
    expect(w.liveTimers()).toEqual([30_000]); // the old timer was cancelled and replaced

    w.advance(29); // 49s after the second player: past the ORIGINAL deadline
    await w.fireDue();
    expect((await viewGame(w.app, id, ann!)).state.phase).toBe('lobby');
    w.advance(1);
    await w.fireDue();
    const view = await viewGame(w.app, id, ann!);
    expect(view.state.phase).toBe('awaiting_roll');
    expect(view.state.players).toHaveLength(3);
  });

  it('starts immediately when a fourth player joins, and takes no fifth', async () => {
    const w = world();
    const id = (await newGame(w.app)).state.id as string;
    const four = await Promise.all([1, 2, 3, 4, 5].map(() => registerPlayer(w.app)));
    for (const p of four.slice(0, 3)) await w.join(id, p);
    const fourth = await w.join(id, four[3]!);
    expect(fourth.json().state).toMatchObject({ phase: 'awaiting_roll', startsAt: null });
    expect(fourth.json().events).toContainEqual({ type: 'game_started' });
    expect(w.liveTimers()).toEqual([60_000]); // only the first player's turn clock is left
    const fifth = await w.join(id, four[4]!);
    expect(fifth.statusCode).toBe(422);
  });

  it('starts only once, however many timers and reads race', async () => {
    const w = world();
    const id = (await newGame(w.app)).state.id as string;
    const [ann, bob] = [await registerPlayer(w.app), await registerPlayer(w.app)];
    await w.join(id, ann);
    await w.join(id, bob);
    w.advance(31);
    // Many readers and the timer all notice the deadline at the same moment
    const views = await Promise.all([...Array(6)].map(() => viewGame(w.app, id, ann)));
    await w.fireDue();
    expect(views.every((v) => v.state.phase === 'awaiting_roll')).toBe(true);
    const after = await viewGame(w.app, id, ann);
    expect(after.state.phase).toBe('awaiting_roll');
    expect(after.state.players).toHaveLength(2);
  });

  it('starts a due room on the next request even if its timer never fired', async () => {
    const w = world();
    const id = (await newGame(w.app)).state.id as string;
    const [ann, bob] = [await registerPlayer(w.app), await registerPlayer(w.app)];
    await w.join(id, ann);
    await w.join(id, bob);
    w.advance(45); // no fireDue: the timer was lost
    expect((await viewGame(w.app, id, bob)).state.phase).toBe('awaiting_roll');
  });

  it('does not let a latecomer into a room whose time has run out', async () => {
    const w = world();
    const id = (await newGame(w.app)).state.id as string;
    const [ann, bob, cy] = await Promise.all([1, 2, 3].map(() => registerPlayer(w.app)));
    await w.join(id, ann!);
    await w.join(id, bob!);
    w.advance(31);
    const late = await w.join(id, cy!);
    expect(late.statusCode).toBe(422);
    const view = await viewGame(w.app, id, ann!);
    expect(view.state.phase).toBe('awaiting_roll');
    expect(view.state.players).toHaveLength(2);
  });

  it('honours room size and countdown set when the room is created', async () => {
    const w = world();
    const small = (await newGame(w.app, { maxPlayers: 2 })).state.id as string;
    const [a, b] = [await registerPlayer(w.app), await registerPlayer(w.app)];
    await w.join(small, a);
    expect((await w.join(small, b)).json().state.phase).toBe('awaiting_roll'); // 2-seat room is full at 2

    const quick = (await newGame(w.app, { startCountdownSeconds: 5 })).state.id as string;
    const [c, d] = [await registerPlayer(w.app), await registerPlayer(w.app)];
    await w.join(quick, c);
    expect((await w.join(quick, d)).json().state.startsAt).toBe(w.now() + 5_000);

    const mk = (payload: object) => w.app.inject({ method: 'POST', url: '/api/v1/games', headers: a.headers, payload });
    for (const bad of [{ maxPlayers: 5 }, { maxPlayers: 1 }, { startCountdownSeconds: -1 }, { startCountdownSeconds: 601 }, { maxPlayers: 2.5 }]) {
      expect((await mk(bad)).statusCode).toBe(400);
    }
  });

  it('no longer has a manual start endpoint', async () => {
    const w = world();
    const id = (await newGame(w.app)).state.id as string;
    const ann = await registerPlayer(w.app);
    await w.join(id, ann);
    expect((await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/actions/start`, headers: ann.headers })).statusCode).toBe(404);
  });
});

describe('rooms: leaving during the countdown', () => {
  async function three() {
    const w = world();
    const id = (await newGame(w.app)).state.id as string;
    const players = await Promise.all([1, 2, 3].map(() => registerPlayer(w.app)));
    for (const p of players) await w.join(id, p);
    const leave = async (who: Registered) => {
      const code = (await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave`, headers: who.headers })).json().confirmationCode;
      return w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave/confirm`, headers: who.headers, payload: { confirmationCode: code } });
    };
    return { w, id, players, leave };
  }

  it('keeps the deadline while two or more remain, and cancels it when one is left', async () => {
    const { w, id, players, leave } = await three();
    const deadline = (await viewGame(w.app, id, players[0]!)).state.startsAt as number;
    w.advance(10);
    const afterOne = await leave(players[2]!);
    expect(afterOne.json().state.startsAt).toBe(deadline); // not extended, not shortened
    expect(w.liveTimers()).toEqual([deadline - w.now()]);

    const afterTwo = await leave(players[1]!);
    expect(afterTwo.json().state.startsAt).toBeNull(); // alone again: wait for players
    expect(w.liveTimers()).toEqual([]);
    w.advance(100);
    await w.fireDue();
    expect((await viewGame(w.app, id, players[0]!)).state.phase).toBe('lobby');

    // A new second player gets a fresh 30 seconds
    const newcomer = await registerPlayer(w.app);
    expect((await w.join(id, newcomer)).json().state.startsAt).toBe(w.now() + 30_000);
  });
});

describe('rooms: listing and quick join', () => {
  const quick = (w: ReturnType<typeof world>, who: Registered, piece = 'dog') =>
    w.app.inject({ method: 'POST', url: '/api/v1/rooms/quick-join', headers: who.headers, payload: { piece } });
  const list = async (w: ReturnType<typeof world>, who: Registered) =>
    (await w.app.inject({ url: '/api/v1/rooms', headers: who.headers })).json().rooms as { id: string; playerCount: number; status: string; secondsUntilStart: number | null }[];

  it('makes a room when none is open, then fills it', async () => {
    const w = world();
    const [a, b, c, d, e] = await Promise.all([1, 2, 3, 4, 5].map(() => registerPlayer(w.app)));
    const first = await quick(w, a!);
    expect(first.statusCode).toBe(201);
    expect(first.json().roomCreated).toBe(true);
    const roomId = first.json().state.id as string;

    const second = await quick(w, b!);
    expect(second.json()).toMatchObject({ roomCreated: false, state: { id: roomId, startsAt: w.now() + 30_000 } });
    expect(await list(w, c!)).toMatchObject([{ id: roomId, playerCount: 2, status: 'starting', secondsUntilStart: 30 }]);

    await quick(w, c!);
    const fourth = await quick(w, d!);
    expect(fourth.json().state).toMatchObject({ id: roomId, phase: 'awaiting_roll' }); // full: started at once
    expect(await list(w, e!)).toEqual([]); // a started room is no longer open

    const fifth = await quick(w, e!); // so the fifth gets a new room
    expect(fifth.json()).toMatchObject({ roomCreated: true });
    expect(fifth.json().state.id).not.toBe(roomId);
  });

  it('prefers the fullest open room', async () => {
    const w = world();
    const players = await Promise.all([...Array(5)].map(() => registerPlayer(w.app)));
    const quiet = (await newGame(w.app)).state.id as string;
    const busy = (await newGame(w.app)).state.id as string;
    await w.join(quiet, players[0]!);
    await w.join(busy, players[1]!);
    await w.join(busy, players[2]!);
    const rooms = await list(w, players[4]!);
    expect(rooms.map((r) => r.id)).toEqual([busy, quiet]); // fullest first
    expect((await quick(w, players[3]!)).json().state.id).toBe(busy);
  });

  it('lists only rooms that are open: not empty, full or started', async () => {
    const w = world();
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => registerPlayer(w.app)));
    await newGame(w.app); // empty
    const duo = (await newGame(w.app, { maxPlayers: 2 })).state.id as string;
    const open = (await newGame(w.app)).state.id as string;
    await w.join(duo, a!);
    await w.join(duo, b!); // full, so it started
    await w.join(open, c!);
    expect((await list(w, a!)).map((r) => r.id)).toEqual([open]);
  });

  it('keeps the one-game-at-a-time rule: quick-join again returns the room you are in', async () => {
    const w = world();
    const a = await registerPlayer(w.app);
    const first = await quick(w, a);
    const again = await quick(w, a);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ rejoined: true, roomCreated: false });
    expect(again.json().state.id).toBe(first.json().state.id);
    expect(again.json().state.players).toHaveLength(1);
    expect((await w.app.inject({ method: 'POST', url: '/api/v1/rooms/quick-join', headers: a.headers, payload: {} })).statusCode).toBe(400);
    expect((await w.app.inject({ url: '/api/v1/rooms' })).statusCode).toBe(401);
  });

  it('puts simultaneous quick-joiners into valid rooms, nobody twice and no room over four', async () => {
    const w = world();
    const players = await Promise.all([...Array(9)].map(() => registerPlayer(w.app)));
    const results = await Promise.all(players.map((p) => quick(w, p)));
    expect(results.every((r) => r.statusCode === 201)).toBe(true);
    const counts = new Map<string, number>();
    for (const r of results) counts.set(r.json().state.id, (counts.get(r.json().state.id) ?? 0) + 1);
    expect([...counts.values()].every((n) => n <= 4)).toBe(true);
    expect([...counts.values()].reduce((x, y) => x + y, 0)).toBe(9);
    // 9 players need 3 rooms: 4 + 4 + 1
    expect([...counts.values()].sort()).toEqual([1, 4, 4]);
  });
});

describe('rooms: surviving a restart', () => {
  it('re-arms a waiting room\'s countdown, and starts a room that came due while the server was down', async () => {
    const path = join(dir, 'rooms.db');
    const first = world(new SqliteGameRepository(path));
    const rooms = [(await newGame(first.app, NO_CLOCK)).state.id as string, (await newGame(first.app, NO_CLOCK)).state.id as string];
    const [a, b, c, d] = await Promise.all([1, 2, 3, 4].map(() => registerPlayer(first.app)));
    await first.join(rooms[0]!, a!);
    await first.join(rooms[0]!, b!); // countdown running
    await first.join(rooms[1]!, c!);
    await first.join(rooms[1]!, d!);
    first.advance(5);
    await first.app.close();

    // 10 seconds later the server comes back: room 0 has 15s left, and both are still counting
    const later = world(new SqliteGameRepository(path), first.now() + 10_000);
    await later.app.ready();
    expect(later.liveTimers().sort()).toEqual([15_000, 15_000]);
    later.advance(16);
    await later.fireDue();
    expect((await viewGame(later.app, rooms[0]!, a!)).state.phase).toBe('awaiting_roll');
    await later.app.close();

    // A server that was down past the deadline starts the rooms as soon as it is back
    const third = world(new SqliteGameRepository(path), first.now() + 3_600_000);
    await third.app.ready();
    expect((await viewGame(third.app, rooms[1]!, c!)).state.phase).toBe('awaiting_roll');
    expect(third.liveTimers()).toEqual([]);
    await third.app.close();
  });
});
