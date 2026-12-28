import { describe, expect, it } from 'vitest';
import { ApiError, EngineClient } from '../src/client.js';

/** A fake fetch that replays the given responses and records each request. */
function fake(...responses: { status: number; body?: unknown; headers?: Record<string, string> }[]) {
  const calls: { url: string; method: string; auth: string | null; body: unknown }[] = [];
  const doFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? 'GET', auth: new Headers(init.headers).get('authorization'), body: init.body ? JSON.parse(init.body as string) : undefined });
    const r = responses.shift() ?? { status: 500 };
    return new Response(r.body === undefined ? '' : JSON.stringify(r.body), { status: r.status, headers: r.headers });
  }) as unknown as typeof fetch;
  const slept: number[] = [];
  return { calls, slept, make: (token: string | null = null) => new EngineClient('http://engine', token, doFetch, async (ms) => void slept.push(ms)) };
}

describe('EngineClient', () => {
  it('registers, remembers the token, and sends it on later requests', async () => {
    const f = fake({ status: 201, body: { playerId: 'p', name: 'Bot', token: 'secret', tokenExpiresAt: null } }, { status: 200, body: { playerId: 'p' } });
    const client = f.make();
    await client.register('Bot');
    await client.me();
    expect(f.calls[0]).toMatchObject({ url: 'http://engine/api/v1/register', method: 'POST', auth: null, body: { name: 'Bot' } });
    expect(f.calls[1]).toMatchObject({ url: 'http://engine/api/v1/me', method: 'GET', auth: 'Bearer secret' });
  });

  it('turns the engine\'s error body into an ApiError carrying the status and code', async () => {
    const f = fake({ status: 409, body: { error: { code: 'NOT_YOUR_TURN', message: 'It is not your turn' } } });
    const err = await f.make('t').roll('g').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: 'NOT_YOUR_TURN', message: 'NOT_YOUR_TURN: It is not your turn' });
  });

  it('copes with an error that has no usual body', async () => {
    const f = fake({ status: 502 });
    expect(await f.make('t').me().catch((e: unknown) => e)).toMatchObject({ status: 502, code: 'UNKNOWN' });
  });

  it('waits out a 429 for as long as the engine says, then retries', async () => {
    const f = fake({ status: 429, headers: { 'retry-after': '7' }, body: { error: { code: 'RATE_LIMITED', message: 'slow down' } } }, { status: 200, body: { playerId: 'p' } });
    await f.make('t').me();
    expect(f.slept).toEqual([7000]);
    expect(f.calls).toHaveLength(2);
  });

  it('gives up on a request that stays rate limited', async () => {
    const limited = { status: 429, headers: { 'retry-after': '1' }, body: { error: { code: 'RATE_LIMITED', message: 'slow down' } } };
    const f = fake(limited, limited, limited, limited, limited, limited, limited);
    expect(await f.make('t').me().catch((e: unknown) => e)).toMatchObject({ status: 429, code: 'RATE_LIMITED' });
    expect(f.calls).toHaveLength(6); // the first try and five retries
  });

  it('maps each action onto its endpoint and body', async () => {
    const f = fake(...Array.from({ length: 6 }, () => ({ status: 200, body: {} })));
    const c = f.make('t');
    await c.roll('g');
    await c.bid('g', 40);
    await c.mortgage('g', 11);
    await c.endTurn('g');
    await c.rejectTrade('g', 't3');
    await c.events('g', 12, 25);
    expect(f.calls.map((x) => [x.method, x.url.replace('http://engine/api/v1', ''), x.body])).toEqual([
      ['POST', '/games/g/actions/roll', {}],
      ['POST', '/games/g/actions/auction/bid', { amount: 40 }],
      ['POST', '/games/g/actions/mortgage', { spaceIndex: 11 }],
      ['POST', '/games/g/actions/end-turn', {}],
      ['POST', '/games/g/trades/t3/reject', {}],
      ['GET', '/games/g/events?after=12&waitSeconds=25', undefined],
    ]);
  });
});
