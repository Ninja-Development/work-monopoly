import { describe, expect, it } from 'vitest';
import { createGame, seededRandom, type GameState } from '../../src/engine/index.js';
import { InMemoryGameRepository, type GameRepository } from '../../src/store/gameRepository.js';
import { DEFAULT_RETENTION, retentionFromEnv, type RetentionPolicy } from '../../src/store/retention.js';
import { SqliteGameRepository } from '../../src/store/sqliteGameRepository.js';
import { startedGameN } from '../helpers.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const policy: RetentionPolicy = { finishedEventsMs: 7 * DAY, finishedGameMs: 30 * DAY, idleLobbyMs: DAY, idleGameMs: 7 * DAY, expiredPlayerMs: 7 * DAY };
const T0 = 1_000_000_000_000;

const backends: [string, (clock: () => number) => GameRepository][] = [
  ['in-memory', (clock) => new InMemoryGameRepository(clock)],
  ['sqlite (:memory:)', (clock) => new SqliteGameRepository(':memory:', clock)],
];

const event = (seq: number) => ({ seq, at: T0, event: { type: 'turn_ended' as const, playerId: 'p' } });

describe.each(backends)('retention: %s', (_name, make) => {
  /** A repository whose clock the test moves, holding a lobby, a running game and a finished game. */
  async function setup() {
    let now = T0;
    const repo = make(() => now);
    const lobby: GameState = createGame({}, 'lobby');
    const running = { ...startedGameN(2, {}, seededRandom(1)).state, id: 'running' };
    const finished: GameState = { ...startedGameN(2, {}, seededRandom(2)).state, id: 'finished', phase: 'finished' };
    await repo.registerPlayer({ id: 'p1', name: 'Ann', token: 't', tokenExpiresAt: null });
    await repo.save(lobby, 'p1', [event(1)]);
    await repo.save(running, undefined, [event(1), event(2)]);
    await repo.save(finished, undefined, [event(1), event(2), event(3)]);
    return { repo, advance: (ms: number) => (now += ms), nowMs: () => now };
  }
  const ids = async (repo: GameRepository) => (await Promise.all(['lobby', 'running', 'finished'].map(async (id) => ((await repo.get(id)) ? id : null)))).filter(Boolean);

  it('keeps everything that is still fresh', async () => {
    const { repo, advance, nowMs } = await setup();
    advance(HOUR);
    const r = await repo.sweep(policy, nowMs());
    expect(r).toEqual({ eventsPruned: 0, finished: [], lobbies: [], idle: [], players: [] });
    expect(await ids(repo)).toEqual(['lobby', 'running', 'finished']);
  });

  it('deletes an idle lobby, and frees the player seated in it', async () => {
    const { repo, advance, nowMs } = await setup();
    expect(await repo.unfinishedGameIds('p1')).toEqual(['lobby']);
    advance(DAY);
    const r = await repo.sweep(policy, nowMs());
    expect(r.lobbies).toEqual(['lobby']);
    expect(await repo.get('lobby')).toBeUndefined();
    expect(await repo.eventsAfter('lobby', 0, 10)).toEqual([]);
    expect(await repo.unfinishedGameIds('p1')).toEqual([]);
    expect(await repo.get('running')).toBeDefined(); // a running game has its own, longer, allowance
  });

  it('treats any change as activity: a game saved again starts its allowance afresh', async () => {
    const { repo, advance, nowMs } = await setup();
    advance(DAY - HOUR);
    await repo.save(createGame({}, 'lobby'), 'p1', []); // someone joined or left
    advance(2 * HOUR);
    expect((await repo.sweep(policy, nowMs())).lobbies).toEqual([]);
    advance(DAY);
    expect((await repo.sweep(policy, nowMs())).lobbies).toEqual(['lobby']);
  });

  it('deletes a started game nobody has acted in for a week', async () => {
    const { repo, advance, nowMs } = await setup();
    advance(7 * DAY);
    const r = await repo.sweep({ ...policy, idleLobbyMs: 0 }, nowMs());
    expect(r.idle).toEqual(['running']);
    expect(await repo.get('running')).toBeUndefined();
    expect(await repo.eventsAfter('running', 0, 10)).toEqual([]);
    expect(await repo.get('lobby')).toBeDefined();
  });

  it('prunes a finished game\'s events first, and keeps the game itself', async () => {
    const { repo, advance, nowMs } = await setup();
    advance(7 * DAY);
    const r = await repo.sweep({ ...policy, idleLobbyMs: 0, idleGameMs: 0, expiredPlayerMs: 0 }, nowMs());
    expect(r.eventsPruned).toBe(3);
    expect(r.finished).toEqual([]);
    expect((await repo.get('finished'))?.phase).toBe('finished');
    expect(await repo.eventsAfter('finished', 0, 10)).toEqual([]);
    expect((await repo.eventsAfter('running', 0, 10)).map((e) => e.seq)).toEqual([1, 2]); // other games keep theirs
    // Nothing more to prune the next time.
    expect((await repo.sweep({ ...policy, idleLobbyMs: 0, idleGameMs: 0, expiredPlayerMs: 0 }, nowMs())).eventsPruned).toBe(0);
  });

  it('deletes a finished game completely after a month', async () => {
    const { repo, advance, nowMs } = await setup();
    advance(30 * DAY);
    const r = await repo.sweep({ ...policy, idleLobbyMs: 0, idleGameMs: 0, expiredPlayerMs: 0 }, nowMs());
    expect(r.finished).toEqual(['finished']);
    expect(r.eventsPruned).toBe(0); // gone with the game, not counted twice
    expect(await repo.get('finished')).toBeUndefined();
    expect(await repo.eventsAfter('finished', 0, 10)).toEqual([]);
  });

  describe('players whose token expired', () => {
    const only = { ...policy, finishedEventsMs: 0, finishedGameMs: 0, idleLobbyMs: 0, idleGameMs: 0 };

    it('deletes one a week after expiry that holds no seat, freeing the name and the token', async () => {
      const { repo, advance, nowMs } = await setup();
      await repo.registerPlayer({ id: 'gone', name: 'Gone', token: 'g', tokenExpiresAt: T0 + DAY });
      advance(DAY + 6 * DAY);
      expect((await repo.sweep(only, nowMs())).players).toEqual([]); // expired 6 days ago
      advance(DAY);
      expect((await repo.sweep(only, nowMs())).players).toEqual(['gone']);
      expect(await repo.findPlayerByToken('g')).toBeUndefined();
      expect(await repo.registerPlayer({ id: 'new', name: 'gone', token: 'n', tokenExpiresAt: null })).toBe('ok');
    });

    it('keeps one that still holds a seat, one whose token never expires, and one that has not expired', async () => {
      const { repo, advance, nowMs } = await setup();
      await repo.registerPlayer({ id: 'seated', name: 'Seated', token: 's', tokenExpiresAt: T0 + DAY });
      await repo.save({ ...startedGameN(2, {}, seededRandom(3)).state, id: 'held' }, 'seated');
      await repo.registerPlayer({ id: 'forever', name: 'Forever', token: 'f', tokenExpiresAt: null });
      await repo.registerPlayer({ id: 'live', name: 'Live', token: 'l', tokenExpiresAt: T0 + 100 * DAY });
      advance(30 * DAY);
      expect((await repo.sweep(only, nowMs())).players).toEqual([]);
      expect(await repo.findPlayerByToken('s')).toBeDefined();
    });

    it('deletes one whose only seat was in a game swept in the same pass', async () => {
      const { repo, advance, nowMs } = await setup();
      await repo.registerPlayer({ id: 'seated', name: 'Seated', token: 's', tokenExpiresAt: T0 + DAY });
      await repo.save({ ...createGame({}, 'tmp-lobby') }, 'seated');
      advance(30 * DAY);
      const r = await repo.sweep(policy, nowMs());
      expect(r.lobbies).toContain('tmp-lobby');
      expect(r.players).toContain('seated');
      expect(await repo.findPlayerByToken('s')).toBeUndefined();
    });

    it('is off when set to 0', async () => {
      const { repo, advance, nowMs } = await setup();
      await repo.registerPlayer({ id: 'gone', name: 'Gone', token: 'g', tokenExpiresAt: T0 + DAY });
      advance(1000 * DAY);
      expect((await repo.sweep({ ...only, expiredPlayerMs: 0 }, nowMs())).players).toEqual([]);
    });
  });

  it('does nothing for a rule set to 0', async () => {
    const { repo, advance, nowMs } = await setup();
    advance(1000 * DAY);
    const r = await repo.sweep({ finishedEventsMs: 0, finishedGameMs: 0, idleLobbyMs: 0, idleGameMs: 0, expiredPlayerMs: 0 }, nowMs());
    expect(r).toEqual({ eventsPruned: 0, finished: [], lobbies: [], idle: [], players: [] });
    expect(await ids(repo)).toEqual(['lobby', 'running', 'finished']);
    expect(await repo.eventsAfter('finished', 0, 10)).toHaveLength(3);
  });
});

describe('retention settings from the environment', () => {
  it('has sensible defaults', () => {
    expect(retentionFromEnv({})).toEqual(DEFAULT_RETENTION);
    expect(DEFAULT_RETENTION).toEqual({ finishedEventsMs: 7 * DAY, finishedGameMs: 30 * DAY, idleLobbyMs: DAY, idleGameMs: 7 * DAY, expiredPlayerMs: 7 * DAY });
  });

  it('reads whole days and hours, with 0 turning a rule off', () => {
    expect(
      retentionFromEnv({ RETAIN_FINISHED_EVENTS_DAYS: '1', RETAIN_FINISHED_GAMES_DAYS: '0', ABANDON_IDLE_LOBBY_HOURS: '3', ABANDON_IDLE_GAME_DAYS: '14' }),
    ).toEqual({ finishedEventsMs: DAY, finishedGameMs: 0, idleLobbyMs: 3 * HOUR, idleGameMs: 14 * DAY, expiredPlayerMs: 7 * DAY });
  });

  it('reads the expired-player rule too', () => {
    expect(retentionFromEnv({ DELETE_EXPIRED_PLAYERS_DAYS: '3' }).expiredPlayerMs).toBe(3 * DAY);
    expect(retentionFromEnv({ DELETE_EXPIRED_PLAYERS_DAYS: '0' }).expiredPlayerMs).toBe(0);
  });

  it('refuses nonsense at startup rather than deleting on a guess', () => {
    for (const bad of ['-1', '1.5', 'abc', '7d']) expect(() => retentionFromEnv({ RETAIN_FINISHED_GAMES_DAYS: bad })).toThrow(/RETAIN_FINISHED_GAMES_DAYS/);
  });
});
