// Malformed, oversized and wrongly typed requests against every route.
import type { Actor, Session, Table } from '../session.js';

const JUNK: unknown[] = [null, true, 0, -1, 1.5, 1e308, Number.MAX_SAFE_INTEGER + 2, '', '1', 'abc', ' ', 'x'.repeat(10_000), [], [1], {}, { valueOf: 1 }, '\u0000', '‮abc', '<script>', "' OR 1=1 --"];

const RAW: [string, string][] = [
  ['cut-off JSON', '{"spaceIndex":'],
  ['not JSON', 'hello'],
  ['an empty body labelled JSON', ''],
  ['JSON with a trailing comma', '{"amount":1,}'],
  ['a bare number', '5'],
  ['a bare string', '"x"'],
  ['null', 'null'],
  ['an array', '[1,2,3]'],
  ['10,000 nested arrays', `${'['.repeat(10_000)}${']'.repeat(10_000)}`],
  ['a __proto__ key', '{"__proto__":{"admin":true},"spaceIndex":1,"amount":1,"piece":"car","name":"z"}'],
  ['a constructor.prototype key', '{"constructor":{"prototype":{"x":1}},"spaceIndex":1}'],
  ['a 2 MB body', JSON.stringify({ name: 'x'.repeat(2_000_000) })],
];

/** For each body field of each route: whether a junk value is acceptable there. */
type Check = (v: unknown) => boolean;
const int = (min: number, max: number): Check => (v) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const text = (max: number): Check => (v) => typeof v === 'string' && v.trim().length >= 1 && v.trim().length <= max;
const bool: Check = (v) => typeof v === 'boolean';
const CREATE: Record<string, Check> = {
  startingCash: int(1, Number.MAX_SAFE_INTEGER), freeParkingJackpot: bool, auctionsEnabled: bool, maxPlayers: int(2, 4), auctionTurnSeconds: int(0, 600),
  turnSeconds: int(0, 3600), debtSeconds: int(0, 3600), tradeSeconds: int(0, 3600), forfeitAfterTimeouts: int(0, 100), rollOffForFirstTurn: bool,
  startCountdownSeconds: int(0, 600), sandbox: bool,
};

export async function input(s: Session, progress: (note: string) => void): Promise<void> {
  const lobby = await s.register('lobby');
  const table = await s.table(2);
  const [a, b] = table.actors as [Actor, Actor];
  const current = () => table.actors.find((x) => x.id === table.view.state.players[table.view.state.currentPlayerIndex]!.id)!;
  const game = `/api/v1/games/${table.id}`;
  const posts = [
    '/api/v1/register', '/api/v1/games', '/api/v1/rooms/quick-join', `${game}/players`, `${game}/leave/confirm`, `${game}/actions/mortgage`, `${game}/actions/build`,
    `${game}/actions/auction/bid`, `${game}/actions/pay-debt`, `${game}/actions/roll`, `${game}/trades`, `${game}/trades/trade-1/accept`, '/api/v1/me/token', '/api/v1/admin/login',
  ];

  for (const path of posts) {
    progress(`bad bodies for ${path.replace(table.id, ':id')}`);
    // Routes that succeed without a body would change what later requests see.
    const harmless = !/register|me\/token|actions\/roll|\/games$/.test(path);
    for (const [label, raw] of RAW) {
      if (path === '/api/v1/me/token' || (!harmless && path.endsWith('roll'))) continue;
      const who = path.includes('register') || path.includes('admin') ? null : path.includes('quick-join') ? lobby : current();
      await s.call(who, `send ${label}`, 'POST', path, { raw, table });
    }
    for (const type of ['text/plain', 'application/xml', 'application/x-www-form-urlencoded', 'nonsense', '']) {
      if (path.includes('me/token') || path.endsWith('roll')) continue;
      await s.call(lobby, `send content-type "${type}"`, 'POST', path, { raw: 'spaceIndex=1', headers: { 'content-type': type }, table });
    }
  }
  await s.refresh(table);

  progress('wrong types in every field');
  for (const [field, ok] of Object.entries(CREATE)) {
    for (const value of JUNK) {
      const r = await s.call(a, `create a game with ${field} = ${JSON.stringify(value)?.slice(0, 40)}`, 'POST', '/api/v1/games', { body: { [field]: value } });
      if (r.status === 201 && !ok(value) && !(value === null && false)) accepted(s, `create:${field}`, `a game was created with a bad ${field}`, r.exchange);
    }
  }
  const fields: [string, string, Check, Record<string, unknown>][] = [
    [`${game}/actions/mortgage`, 'spaceIndex', int(0, 39), {}],
    [`${game}/actions/build`, 'spaceIndex', int(0, 39), {}],
    [`${game}/actions/auction/bid`, 'amount', int(1, Number.MAX_SAFE_INTEGER), {}],
    [`${game}/trades`, 'toPlayerId', (v) => typeof v === 'string' && v.length > 0, { give: { cash: 1 } }],
    [`${game}/trades`, 'give', (v) => typeof v === 'object' && v !== null, { toPlayerId: b.id }],
    [`${game}/trades`, 'unmortgage', Array.isArray, { toPlayerId: b.id, give: { cash: 1 } }],
    [`${game}/players`, 'piece', text(20), {}],
    ['/api/v1/register', 'name', text(40), {}],
  ];
  for (const [path, field, ok, rest] of fields) {
    for (const value of JUNK) {
      const trying = `send ${field} = ${JSON.stringify(value)?.slice(0, 40)}`;
      const r = await s.change(table, a, 'other', path, { ...rest, [field]: value }, trying);
      if (r.status < 300 && !ok(value)) accepted(s, `${path.replace(table.id, ':id')}:${field}`, `${field} of the wrong type or range was accepted`, r.exchange);
    }
  }
  for (const value of JUNK) {
    for (const assets of [{ cash: value }, { properties: value }, { jailCards: value }, { properties: [value] }, { jailCards: [value] }]) {
      await s.change(table, a, 'other', `${game}/trades`, { toPlayerId: b.id, give: assets }, `trade with give = ${JSON.stringify(assets).slice(0, 60)}`);
    }
  }

  progress('unknown ids, paths and methods');
  const ids = ['nope', '00000000-0000-0000-0000-000000000000', '../admin', '%2e%2e%2f', '%00', '__proto__', 'constructor', 'toString', 'a'.repeat(5000), '%E2%80%AE', '%'];
  for (const id of ids) {
    const label = id.slice(0, 30);
    await s.call(a, `read game "${label}"`, 'GET', `/api/v1/games/${id}`);
    await s.call(a, `roll in game "${label}"`, 'POST', `/api/v1/games/${id}/actions/roll`);
    await s.call(a, `join game "${label}"`, 'POST', `/api/v1/games/${id}/players`, { body: { piece: 'car' } });
    await s.call(a, `events of game "${label}"`, 'GET', `/api/v1/games/${id}/events`);
    await s.change(table, a, 'other', `${game}/trades/${id}/accept`, undefined, `accept trade "${label}"`);
  }
  for (const query of ['after=-1', 'after=abc', 'after=1e99', 'limit=0', 'limit=100000000', 'waitSeconds=999', 'waitSeconds=-5', 'after=1&after=2', 'limit[]=1', '__proto__=1']) {
    await s.call(a, `events with ?${query}`, 'GET', `${game}/events?${query}`);
  }
  for (const query of ['limit=-1', 'offset=-1', 'limit=abc', 'scope=all%27', 'offset=1e99', 'limit=101', 'scope=__proto__']) {
    await s.call(a, `leaderboard with ?${query}`, 'GET', `/api/v1/leaderboard?${query}`);
  }
  for (const [method, path] of [['GET', '/'], ['GET', '/api/v1/nothing'], ['DELETE', game], ['PUT', game], ['PATCH', '/api/v1/games'], ['GET', `${game}/actions/roll`], ['POST', `${game}/actions/teleport`], ['GET', '/api/v1/games/']]) {
    await s.call(a, `${method} a route that does not exist`, method!, path!);
  }
}

function accepted(s: Session, key: string, title: string, exchange: Parameters<Session['fail']>[2] extends infer T ? (T extends { exchange?: infer E } ? E : never) : never): void {
  s.fail({ key: `accepted:${key}`, severity: 'medium', category: 'validation', title: `${title} (${key})`, expected: '400 VALIDATION_ERROR or a rule error', actual: `accepted with ${exchange!.status}` }, exchange!.trying, { exchange });
}

export type { Table };
