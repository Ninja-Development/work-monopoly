import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Reference } from '../src/docs/Docs';
import { Guide } from '../src/docs/Guide';
import { ACTIONS, ERRORS, PHASES } from '../src/docs/guideData';
import { bodySchema, curlFor, endpointId, endpoints, errorCodes, exampleOf, isEventModel, typeParts, partsText, type Spec } from '../src/docs/spec';

// The committed copy of the engine's OpenAPI document (a test may read it; the page itself fetches it from the engine).
const spec = JSON.parse(readFileSync(new URL('../../docs/openapi.json', import.meta.url), 'utf8')) as Spec;
const eps = endpoints(spec);
const find = (method: string, path: string) => eps.find((e) => e.method === method && e.path === path)!;
const BASE = 'http://localhost:3000/api/v1';

describe('endpoints', () => {
  it('finds every operation in the document, each with its own anchor', () => {
    const operations = Object.values(spec.paths).reduce((n, item) => n + Object.keys(item).length, 0);
    expect(eps).toHaveLength(operations);
    expect(new Set(eps.map((e) => e.id)).size).toBe(eps.length);
  });
  it('names anchors readably', () => {
    expect(endpointId('POST', '/api/v1/games/{id}/actions/roll')).toBe('post-games-id-actions-roll');
    expect(endpointId('GET', '/health')).toBe('get-health');
  });
  it('knows which endpoints need a token', () => {
    expect(find('POST', '/api/v1/register').needsToken).toBe(false);
    expect(find('GET', '/health').needsToken).toBe(false);
    expect(find('POST', '/api/v1/games/{id}/actions/roll').needsToken).toBe(true);
  });
  it('lists tags in the document order', () => {
    const tags = [...new Set(eps.map((e) => e.tag))];
    expect(tags).toEqual(spec.tags.map((t) => t.name).filter((t) => tags.includes(t)));
  });
});

describe('what the guide says matches the engine', () => {
  it('describes every error code the API can send, and no other', () => {
    expect(ERRORS.map((e) => e.code).sort()).toEqual(errorCodes(spec).sort());
  });
  it('names every action in availableActions (start_game is the room starting itself)', () => {
    const all = (spec.components.schemas.ActionType!.enum ?? []).map(String).sort();
    expect([...ACTIONS.map((a) => a.action), 'start_game'].sort()).toEqual(all);
  });
  it('points each action at a call that exists', () => {
    for (const a of ACTIONS) {
      const first = a.call.split(',')[0]!;
      const [method, path] = first.split(' ') as [string, string];
      const item = spec.paths[`/api/v1${path}`];
      expect(item?.[method.toLowerCase()], a.call).toBeDefined();
    }
  });
  it('covers every phase', () => {
    expect(PHASES.map((p) => p.phase).sort()).toEqual((spec.components.schemas.GamePhase!.enum ?? []).map(String).sort());
  });
});

describe('type labels', () => {
  const label = (schema: object) => partsText(typeParts(spec, schema));
  it('says what a field holds', () => {
    expect(label({ type: 'integer' })).toBe('integer');
    expect(label({ type: 'array', items: { $ref: '#/components/schemas/Property' } })).toBe('array of Property');
    expect(label({ oneOf: [{ type: 'integer' }, { type: 'null' }] })).toBe('integer | null');
    expect(label({ enum: ['chance', 'community_chest'] })).toBe('"chance" | "community_chest"');
  });
});

describe('examples', () => {
  it('builds a body that fits the schema', () => {
    const bid = bodySchema(find('POST', '/api/v1/games/{id}/actions/auction/bid').op)!;
    expect(exampleOf(spec, bid)).toEqual({ amount: 1 });
    const mortgage = bodySchema(find('POST', '/api/v1/games/{id}/actions/mortgage').op)!;
    expect(exampleOf(spec, mortgage)).toEqual({ spaceIndex: 0 });
  });
  it('shows a trade with both sides', () => {
    const trade = exampleOf(spec, bodySchema(find('POST', '/api/v1/games/{id}/trades').op)!) as Record<string, unknown>;
    expect(Object.keys(trade)).toEqual(expect.arrayContaining(['toPlayerId', 'give', 'receive']));
  });
  it('does not loop on a model that refers to itself, or run on for ever', () => {
    const view = exampleOf(spec, { $ref: '#/components/schemas/GameView' });
    expect(JSON.stringify(view).length).toBeLessThan(60_000);
  });
});

describe('curl examples', () => {
  it('sends the token, and a body where there is one', () => {
    const bid = curlFor(spec, BASE, find('POST', '/api/v1/games/{id}/actions/auction/bid'));
    expect(bid).toContain('-X POST "http://localhost:3000/api/v1/games/<id>/actions/auction/bid"');
    expect(bid).toContain('Authorization: Bearer $TOKEN');
    expect(bid).toContain(`-d '{"amount":1}'`);
  });
  it('leaves the token off where none is needed, and does not say -X GET', () => {
    const register = curlFor(spec, BASE, find('POST', '/api/v1/register'));
    expect(register).not.toContain('Authorization');
    expect(register).toContain('"name"');
    expect(curlFor(spec, BASE, find('GET', '/api/v1/me'))).toMatch(/^curl "http:\/\/localhost:3000\/api\/v1\/me"/);
    expect(curlFor(spec, BASE, find('GET', '/health'))).toMatch(/^curl "http:\/\/localhost:3000\/health"/);
  });
});

describe('the rendered documentation', () => {
  const events = new Set(Object.keys(spec.components.schemas).filter(isEventModel));
  const html = renderToStaticMarkup(<><Guide /><Reference spec={spec} base={BASE} /></>);

  it('renders every endpoint, event and model without a stray object', () => {
    for (const e of eps) expect(html, `${e.method} ${e.path}`).toContain(`id="${e.id}"`);
    for (const name of events) expect(html, name).toContain(`id="event-${name}"`);
    for (const name of Object.keys(spec.components.schemas).filter((n) => !events.has(n) && n !== 'Event')) expect(html, name).toContain(`id="model-${name}"`);
    expect(html).not.toContain('[object Object]');
    expect(html).not.toContain('undefined');
  });
  it('explains the game loop and shows the error table', () => {
    expect(html).toContain('id="guide-loop"');
    expect(html).toContain('NOT_YOUR_TURN');
    expect(html).toContain('availableActions');
  });
  it('shows what an endpoint takes and returns', () => {
    const roll = html.slice(html.indexOf('id="post-games-id-actions-roll"'));
    expect(roll.slice(0, roll.indexOf('</article>'))).toContain('Returns');
    const bid = html.slice(html.indexOf('id="post-games-id-actions-auction-bid"'));
    const card = bid.slice(0, bid.indexOf('</article>'));
    expect(card).toContain('<code>amount</code>');
    expect(card).toContain('greater than 0');
  });
  it('links model names to their entries', () => {
    expect(html).toContain('href="#/docs/model-GameState"');
  });
});
