import { RateLimiter } from '../../src/api/rateLimit.js';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/api/server.js';
import { buildOpenApiDocument } from '../../src/api/openapi.js';
import { registerGameRoutes } from '../../src/api/routes/games.js';
import { registerAdminRoutes } from '../../src/api/routes/admin.js';
import { AdminSessions } from '../../src/api/adminAuth.js';
import { newGame } from './helpers.js';
import type { GameService } from '../../src/store/gameService.js';

type Doc = ReturnType<typeof buildOpenApiDocument> & {
  paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
};
const doc = () => buildOpenApiDocument() as Doc;

/** Every "METHOD /path" the server really registers (health and spec routes included). */
async function registeredRoutes(): Promise<string[]> {
  const app = Fastify();
  const found = new Set<string>();
  app.addHook('onRoute', (r) => {
    for (const m of [r.method].flat()) if (m !== 'HEAD' && m !== 'OPTIONS') found.add(`${m.toLowerCase()} ${r.url.replace(/:(\w+)/g, '{$1}')}`);
  });
  app.get('/health', async () => ({}));
  app.get('/api/v1/openapi.json', async () => ({}));
  const limiter = new RateLimiter({ registerPerHour: 0, requestsPerMinute: 0, authFailuresPerMinute: 0 });
  registerGameRoutes(app, {} as GameService, limiter);
  registerAdminRoutes(app, {} as GameService, limiter, new AdminSessions('x'), { startedAt: 0, now: Date.now });
  await app.ready(); // child plugin contexts register their routes on ready
  return [...found].sort();
}

describe('OpenAPI document', () => {
  it('documents exactly the routes the server registers', async () => {
    const documented = Object.entries(doc().paths)
      .flatMap(([path, ops]) => Object.keys(ops).map((m) => `${m} ${path}`))
      .sort();
    expect(documented).toEqual(await registeredRoutes());
  });

  it('resolves every $ref', () => {
    const text = JSON.stringify(doc());
    const schemas = (doc() as unknown as { components: { schemas: Record<string, unknown> } }).components.schemas;
    for (const m of text.matchAll(/"#\/components\/schemas\/(\w+)"/g)) expect(schemas).toHaveProperty(m[1]!);
  });

  it('gives each operation a unique operationId and a success response', () => {
    const ids = new Set<string>();
    for (const ops of Object.values(doc().paths)) {
      for (const op of Object.values(ops) as { operationId: string; responses: Record<string, unknown> }[]) {
        expect(ids.has(op.operationId)).toBe(false);
        ids.add(op.operationId);
        expect(Object.keys(op.responses).some((c) => c.startsWith('2'))).toBe(true);
      }
    }
  });

  it('is served by the API and matches the committed docs/openapi.json (run `npm run openapi` to refresh)', async () => {
    const served = await buildApp().inject({ method: 'GET', url: '/api/v1/openapi.json' });
    expect(served.statusCode).toBe(200);
    expect(served.json()).toEqual(doc());
    const committed = JSON.parse(readFileSync(new URL('../../docs/openapi.json', import.meta.url), 'utf8'));
    expect(committed).toEqual(doc());
  });

  it('describes request bodies that match what the handlers validate', () => {
    const post = doc().paths['/api/v1/games/{id}/actions/auction/bid']!.post as unknown as {
      requestBody: { content: { 'application/json': { schema: { required: string[]; properties: { amount: { type: string } } } } } };
    };
    const schema = post.requestBody.content['application/json'].schema;
    expect(schema.required).toEqual(['amount']);
    expect(schema.properties.amount.type).toBe('integer');
  });

  it('lists every action a game view can return', async () => {
    const app = buildApp();
    const game = await newGame(app);
    expect(game.state.phase).toBe('lobby');
    const spec = JSON.stringify(doc());
    for (const a of ['roll_dice', 'propose_trade', 'pay_debt', 'declare_bankruptcy']) expect(spec).toContain(`"${a}"`);
  });
});
