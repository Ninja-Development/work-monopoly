import { describe, expect, it } from 'vitest';
import { InMemoryGameRepository } from '../../src/store/gameRepository.js';
import { DEFAULT_RETENTION } from '../../src/store/retention.js';
import { registerPlayer, world, type Registered } from './helpers.js';

const HOUR_S = 3600;
const DAY_S = 24 * HOUR_S;
const DAY = DAY_S * 1000;
const START = 1_000_000_000_000;

/** A server whose tokens last 30 days from last use, with a clock the test moves. */
function server(tokenTtlMs = 30 * DAY, retention = false) {
  return world((now) => new InMemoryGameRepository(now), START, undefined, retention ? DEFAULT_RETENTION : undefined, { tokenTtlMs });
}
type World = ReturnType<typeof server>;
const me = (w: World, who: Registered, headers = who.headers) => w.app.inject({ url: '/api/v1/me', headers });

describe('token expiry', () => {
  it('stamps a registration with the moment its token would lapse', async () => {
    const w = server();
    const reg = await w.app.inject({ method: 'POST', url: '/api/v1/register', payload: { name: 'Ann' } });
    expect(reg.json().tokenExpiresAt).toBe(START + 30 * DAY);
  });

  it('refuses a token that went unused past its lifetime, with a code that says so', async () => {
    const w = server();
    const ann = await registerPlayer(w.app, 'Ann');
    w.advance(30 * DAY_S - 1);
    expect((await me(w, ann)).statusCode).toBe(200);
    w.advance(31 * DAY_S);
    const res = await me(w, ann);
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('TOKEN_EXPIRED');
    expect(res.json().error.message).toMatch(/Register again/);
  });

  it('keeps a token alive for as long as it is used', async () => {
    const w = server();
    const ann = await registerPlayer(w.app, 'Ann');
    for (let i = 0; i < 10; i++) {
      w.advance(20 * DAY_S); // each gap is shorter than the lifetime, the total is far longer
      const res = await me(w, ann);
      expect(res.statusCode).toBe(200);
      expect(res.json().tokenExpiresAt).toBe(w.now() + 30 * DAY);
    }
  });

  it('pushes the expiry forward at most about once an hour, so most requests cost no write', async () => {
    const w = server();
    const ann = await registerPlayer(w.app, 'Ann');
    w.advance(10 * DAY_S);
    const first = (await me(w, ann)).json().tokenExpiresAt;
    w.advance(60);
    expect((await me(w, ann)).json().tokenExpiresAt).toBe(first); // a minute later: unchanged
    w.advance(2 * HOUR_S);
    expect((await me(w, ann)).json().tokenExpiresAt).toBe(w.now() + 30 * DAY);
  });

  it('gives a player registered before expiry existed an expiry on first use', async () => {
    const w = server();
    await w.repo.registerPlayer({ id: 'old', name: 'Old', token: 'legacy-token', tokenExpiresAt: null });
    const res = await w.app.inject({ url: '/api/v1/me', headers: { authorization: 'Bearer legacy-token' } });
    expect(res.json().tokenExpiresAt).toBe(START + 30 * DAY);
  });

  it('never expires tokens when the lifetime is 0, even one that has a stored expiry', async () => {
    const w = server(0);
    const ann = await registerPlayer(w.app, 'Ann');
    expect(ann).toMatchObject({ tokenExpiresAt: null });
    await w.repo.setTokenExpiry(ann.playerId, START + 1000); // left over from an earlier setting
    w.advance(1000 * DAY_S);
    expect((await me(w, ann)).statusCode).toBe(200);
  });

  describe('replacing a token', () => {
    it('hands out a new token and kills the old one at once', async () => {
      const w = server();
      const ann = await registerPlayer(w.app, 'Ann');
      w.advance(5 * DAY_S);
      const res = await w.app.inject({ method: 'POST', url: '/api/v1/me/token', headers: ann.headers });
      expect(res.statusCode).toBe(200);
      const { token, tokenExpiresAt } = res.json();
      expect(token).not.toBe(ann.token);
      expect(tokenExpiresAt).toBe(w.now() + 30 * DAY);

      const old = await me(w, ann);
      expect(old.statusCode).toBe(401);
      expect(old.json().error.code).toBe('NOT_REGISTERED');
      const fresh = await me(w, ann, { authorization: `Bearer ${token}` });
      expect(fresh.json()).toMatchObject({ playerId: ann.playerId, name: 'Ann' });
    });

    it('needs a valid token to ask', async () => {
      const w = server();
      const res = await w.app.inject({ method: 'POST', url: '/api/v1/me/token' });
      expect(res.statusCode).toBe(401);
    });

    it('cannot rescue a token that has already expired', async () => {
      const w = server();
      const ann = await registerPlayer(w.app, 'Ann');
      w.advance(31 * DAY_S);
      const res = await w.app.inject({ method: 'POST', url: '/api/v1/me/token', headers: ann.headers });
      expect(res.json().error.code).toBe('TOKEN_EXPIRED');
    });
  });

  describe('cleaning up the registrations that lapsed', () => {
    /** Moves time forward a day at a time, letting the hourly sweep timer fire as it would. */
    const pass = async (w: World, days: number) => {
      for (let d = 0; d < days; d++) {
        w.advance(DAY_S);
        await w.fireDue();
      }
    };

    it('deletes a lapsed player a week after the token expired, which frees their name', async () => {
      const w = server(30 * DAY, true);
      const bob = await registerPlayer(w.app, 'Bob');
      await w.app.ready();
      await pass(w, 36); // expired 6 days ago: still held
      expect((await w.app.inject({ method: 'POST', url: '/api/v1/register', payload: { name: 'Bob' } })).json().error.code).toBe('NAME_TAKEN');
      await pass(w, 2);
      const again = await w.app.inject({ method: 'POST', url: '/api/v1/register', payload: { name: 'Bob' } });
      expect(again.statusCode).toBe(201);
      expect(again.json().playerId).not.toBe(bob.playerId);
    });

    it('never touches a player who keeps using their token', async () => {
      const w = server(30 * DAY, true);
      const ann = await registerPlayer(w.app, 'Ann');
      await w.app.ready();
      for (let i = 0; i < 12; i++) {
        await pass(w, 10);
        expect((await me(w, ann)).statusCode).toBe(200);
      }
    });
  });
});
