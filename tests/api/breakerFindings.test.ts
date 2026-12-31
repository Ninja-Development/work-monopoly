// Regression tests for faults found by Breaker-App in how the API treats bad input.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { buildApp } from '../../src/api/server.js';
import { registerPlayer } from './helpers.js';

const app = buildApp();
let base = '';
beforeAll(async () => {
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
afterAll(() => app.close());

const register = (body: string, type = 'application/json') =>
  app.inject({ method: 'POST', url: '/api/v1/register', headers: { 'content-type': type }, payload: body });
const named = (name: string) => register(JSON.stringify({ name }));

describe('requests that never reach a rule are refused, not crashed on', () => {
  it.each([
    ['broken JSON', '{"name":', 'application/json', 400, 'VALIDATION_ERROR'],
    ['an empty JSON body', '', 'application/json', 400, 'VALIDATION_ERROR'],
    ['a body that is too large', JSON.stringify({ name: 'x'.repeat(2_000_000) }), 'application/json', 413, 'PAYLOAD_TOO_LARGE'],
    ['an unsupported media type', '<a/>', 'application/xml', 415, 'UNSUPPORTED_MEDIA_TYPE'],
  ])('%s', async (_label, body, type, status, code) => {
    const res = await register(body, type);
    expect(res.statusCode).toBe(status);
    expect(res.json()).toEqual({ error: { code, message: expect.any(String) } });
  });

  // Over a real socket: the router handles these before anything `inject` can be trusted to reproduce.
  it.each([
    ['an unknown route', 'GET', '/nothing', 404, 'NOT_FOUND'],
    ['an unknown method', 'DELETE', '/api/v1/games/x', 404, 'NOT_FOUND'],
    ['a malformed URL', 'GET', '/api/v1/games/%', 400, 'VALIDATION_ERROR'],
    ['an over-long id', 'GET', `/api/v1/games/${'a'.repeat(600)}`, 414, 'VALIDATION_ERROR'],
  ])('%s', async (_label, method, path, status, code) => {
    const res = await fetch(base + path, { method });
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: { code, message: expect.any(String) } });
  });
});

describe('names must be what they look like', () => {
  it.each([
    ['a zero-width space', 'Ze\u200Bd'],
    ['a soft hyphen', 'Ze\u00ADd'],
    ['a Cyrillic e among Latin letters', 'Z\u0435d'],
    ['only invisible characters', '\u200B\u200B'],
    ['a blank braille cell', '\u2800'],
    ['control characters', 'Ze\u0007d'],
    ['a right-to-left override', 'Ze\u202Ed'],
    ['a new line', 'Ze\nd'],
  ])('refuses %s', async (_label, name) => {
    const res = await named(name);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });

  it.each(['Zed Ø-7', 'Зоя', 'Νίκος', '李雷', 'Sam ❤️', 'Jo 👩‍🚀', '👍🏽'])('accepts %s', async (name) => {
    expect((await named(name)).statusCode).toBe(201);
  });
});

describe('the token needs its Bearer scheme', () => {
  it('refuses a bare token', async () => {
    const who = await registerPlayer(app, 'Bare');
    const me = (authorization: string) => app.inject({ url: '/api/v1/me', headers: { authorization } });
    expect((await me(who.token)).statusCode).toBe(401);
    expect((await me(`bearer ${who.token}`)).statusCode).toBe(200);
  });

  it('for the organiser too', async () => {
    const login = await app.inject({ method: 'POST', url: '/api/v1/admin/login', payload: { password: 'monopoly' } });
    const res = await app.inject({ url: '/api/v1/admin/overview', headers: { authorization: login.json().token } });
    expect(res.statusCode).toBe(401);
  });
});
