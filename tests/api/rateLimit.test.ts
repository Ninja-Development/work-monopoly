import { describe, expect, it } from 'vitest';
import { rateLimitsFromEnv, trustProxyFromEnv, type RateLimits } from '../../src/api/rateLimit.js';
import { InMemoryGameRepository } from '../../src/store/gameRepository.js';
import { registerPlayer, world } from './helpers.js';

const OFF: RateLimits = { registerPerHour: 0, requestsPerMinute: 0, authFailuresPerMinute: 0 };

function server(limits: Partial<RateLimits>, extra: { trustProxy?: boolean } = {}) {
  return world(new InMemoryGameRepository(), 1_000_000, undefined, undefined, { rateLimits: { ...OFF, ...limits }, ...extra });
}
type World = ReturnType<typeof server>;

const register = (w: World, name: string, headers: Record<string, string> = {}, remoteAddress?: string) =>
  w.app.inject({ method: 'POST', url: '/api/v1/register', payload: { name }, headers, ...(remoteAddress ? { remoteAddress } : {}) });
const bad = (w: World, remoteAddress?: string) =>
  w.app.inject({ url: '/api/v1/me', headers: { authorization: 'Bearer nope' }, ...(remoteAddress ? { remoteAddress } : {}) });

describe('rate limiting', () => {
  it('is off unless limits are given', async () => {
    const w = world();
    const res = await register(w, 'Ann');
    expect(res.statusCode).toBe(201);
    expect(res.headers['ratelimit-limit']).toBeUndefined();
  });

  describe('registration', () => {
    it('allows a few per address per hour, then refuses with 429, the standard error shape and Retry-After', async () => {
      const w = server({ registerPerHour: 3 });
      for (const n of ['A', 'B', 'C']) expect((await register(w, n)).statusCode).toBe(201);
      const res = await register(w, 'D');
      expect(res.statusCode).toBe(429);
      expect(res.json()).toEqual({ error: { code: 'RATE_LIMITED', message: expect.stringContaining('Too many registrations') } });
      expect(res.headers['retry-after']).toBe('3600');
      expect(res.headers['ratelimit-remaining']).toBe('0');
      expect(res.headers['content-type']).toMatch(/json/);
    });

    it('counts attempts that fail too, and opens again once the hour is over', async () => {
      const w = server({ registerPerHour: 2 });
      expect((await register(w, 'Ann')).statusCode).toBe(201);
      expect((await register(w, 'ann')).statusCode).toBe(409); // name taken, still counted
      expect((await register(w, 'Bob')).statusCode).toBe(429);
      w.advance(3599);
      expect((await register(w, 'Bob')).statusCode).toBe(429);
      w.advance(2);
      expect((await register(w, 'Bob')).statusCode).toBe(201);
    });

    it('reports the budget left on each response', async () => {
      const w = server({ registerPerHour: 5 });
      const res = await register(w, 'Ann');
      expect(res.headers['ratelimit-limit']).toBe('5');
      expect(res.headers['ratelimit-remaining']).toBe('4');
      expect(res.headers['ratelimit-reset']).toBe('3600');
    });

    it('limits each address separately', async () => {
      const w = server({ registerPerHour: 1 });
      expect((await register(w, 'A', {}, '10.0.0.1')).statusCode).toBe(201);
      expect((await register(w, 'B', {}, '10.0.0.1')).statusCode).toBe(429);
      expect((await register(w, 'C', {}, '10.0.0.2')).statusCode).toBe(201);
    });

    it('ignores X-Forwarded-For unless told it sits behind a proxy', async () => {
      const direct = server({ registerPerHour: 1 });
      expect((await register(direct, 'A', { 'x-forwarded-for': '1.1.1.1' })).statusCode).toBe(201);
      expect((await register(direct, 'B', { 'x-forwarded-for': '2.2.2.2' })).statusCode).toBe(429); // a faked header buys nothing

      const proxied = server({ registerPerHour: 1 }, { trustProxy: true });
      expect((await register(proxied, 'A', { 'x-forwarded-for': '1.1.1.1' })).statusCode).toBe(201);
      expect((await register(proxied, 'B', { 'x-forwarded-for': '2.2.2.2' })).statusCode).toBe(201);
      expect((await register(proxied, 'C', { 'x-forwarded-for': '1.1.1.1' })).statusCode).toBe(429);
    });
  });

  describe('requests by a registered player', () => {
    it('allows the budget per minute, then refuses until the minute is over', async () => {
      const w = server({ requestsPerMinute: 5 });
      const ann = await registerPlayer(w.app, 'Ann');
      const get = () => w.app.inject({ url: '/api/v1/me', headers: ann.headers });
      for (let i = 0; i < 5; i++) expect((await get()).statusCode).toBe(200);
      const res = await get();
      expect(res.statusCode).toBe(429);
      expect(res.json().error.code).toBe('RATE_LIMITED');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      w.advance(61);
      expect((await get()).statusCode).toBe(200);
    });

    it('gives every player their own budget, even from one address', async () => {
      const w = server({ requestsPerMinute: 2 });
      const [ann, bob] = [await registerPlayer(w.app, 'Ann'), await registerPlayer(w.app, 'Bob')];
      const get = (who: typeof ann) => w.app.inject({ url: '/api/v1/me', headers: who.headers });
      await get(ann);
      await get(ann);
      expect((await get(ann)).statusCode).toBe(429);
      expect((await get(bob)).statusCode).toBe(200);
    });

    it('counts a rejected action, since it still costs the server work', async () => {
      const w = server({ requestsPerMinute: 2 });
      const ann = await registerPlayer(w.app, 'Ann');
      const roll = () => w.app.inject({ method: 'POST', url: '/api/v1/games/missing/actions/roll', headers: ann.headers, payload: {} });
      expect((await roll()).statusCode).toBe(404);
      expect((await roll()).statusCode).toBe(404);
      expect((await roll()).statusCode).toBe(429);
    });

    it('tells the client how much budget is left', async () => {
      const w = server({ requestsPerMinute: 10 });
      const ann = await registerPlayer(w.app, 'Ann');
      const res = await w.app.inject({ url: '/api/v1/me', headers: ann.headers });
      expect(res.headers['ratelimit-limit']).toBe('10');
      expect(res.headers['ratelimit-remaining']).toBe('9');
    });

    it('never limits /health or the OpenAPI document', async () => {
      const w = server({ requestsPerMinute: 1, registerPerHour: 1, authFailuresPerMinute: 1 });
      for (let i = 0; i < 5; i++) {
        expect((await w.app.inject({ url: '/health' })).statusCode).toBe(200);
        expect((await w.app.inject({ url: '/api/v1/openapi.json' })).statusCode).toBe(200);
      }
    });
  });

  describe('bad credentials', () => {
    it('answers 401 until the allowance is spent, then locks the address out with 429', async () => {
      const w = server({ authFailuresPerMinute: 3 });
      const ann = await registerPlayer(w.app, 'Ann');
      for (let i = 0; i < 3; i++) expect((await bad(w)).statusCode).toBe(401);
      expect((await bad(w)).statusCode).toBe(429);
      // Locked out means locked out: even a correct token from that address is refused.
      expect((await w.app.inject({ url: '/api/v1/me', headers: ann.headers })).statusCode).toBe(429);
    });

    it('lets the address back after the minute', async () => {
      const w = server({ authFailuresPerMinute: 2 });
      const ann = await registerPlayer(w.app, 'Ann');
      await bad(w);
      await bad(w);
      expect((await bad(w)).statusCode).toBe(429);
      w.advance(61);
      expect((await w.app.inject({ url: '/api/v1/me', headers: ann.headers })).statusCode).toBe(200);
    });

    it('does not lock out other addresses, and good requests never add to the count', async () => {
      const w = server({ authFailuresPerMinute: 2 });
      const ann = await registerPlayer(w.app, 'Ann');
      for (let i = 0; i < 10; i++) expect((await w.app.inject({ url: '/api/v1/me', headers: ann.headers })).statusCode).toBe(200);
      await bad(w, '10.0.0.7');
      await bad(w, '10.0.0.7');
      expect((await bad(w, '10.0.0.7')).statusCode).toBe(429);
      expect((await w.app.inject({ url: '/api/v1/me', headers: ann.headers })).statusCode).toBe(200);
    });
  });
});

describe('rate limit settings from the environment', () => {
  it('has sensible defaults', () => {
    expect(rateLimitsFromEnv({})).toEqual({ registerPerHour: 10, requestsPerMinute: 300, authFailuresPerMinute: 30 });
  });

  it('reads whole numbers, with 0 turning a limit off', () => {
    expect(rateLimitsFromEnv({ RATE_LIMIT_REGISTER_PER_HOUR: '0', RATE_LIMIT_REQUESTS_PER_MINUTE: '60', RATE_LIMIT_AUTH_FAILURES_PER_MINUTE: '5' })).toEqual({
      registerPerHour: 0,
      requestsPerMinute: 60,
      authFailuresPerMinute: 5,
    });
  });

  it('refuses values it cannot read, naming the variable', () => {
    for (const bad of ['many', '-1', '1.5']) {
      expect(() => rateLimitsFromEnv({ RATE_LIMIT_REQUESTS_PER_MINUTE: bad })).toThrow(/RATE_LIMIT_REQUESTS_PER_MINUTE/);
    }
  });

  it('reads TRUST_PROXY as true or false and refuses anything else', () => {
    expect(trustProxyFromEnv({})).toBe(false);
    expect(trustProxyFromEnv({ TRUST_PROXY: 'false' })).toBe(false);
    expect(trustProxyFromEnv({ TRUST_PROXY: 'true' })).toBe(true);
    expect(() => trustProxyFromEnv({ TRUST_PROXY: 'yes' })).toThrow(/TRUST_PROXY/);
  });
});
