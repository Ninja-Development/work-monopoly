// Who is allowed to do what: tokens, identities, names and the organiser's endpoints.
import { send } from '../http.js';
import { isView } from '../oracle/view.js';
import type { Actor, Session } from '../session.js';

export async function access(s: Session): Promise<void> {
  const table = await s.table(2);
  const outsider = await s.register('outsider');
  const [a] = table.actors as [Actor];
  const game = `/api/v1/games/${table.id}`;
  const wrong = (key: string, severity: 'critical' | 'high' | 'medium' | 'low' | 'info', title: string, expected: string, actual: string, exchange: Parameters<Session['fail']>[2]) =>
    s.fail({ key: `access:${key}`, severity, category: 'security', title, expected, actual }, title, exchange);
  const refused = async (key: string, title: string, who: Actor | null, method: string, path: string, headers: Record<string, string> = {}, body?: unknown, severity: 'critical' | 'high' | 'medium' | 'low' = 'critical') => {
    const r = await s.call(who, title, method, path, { headers, body, table });
    if (r.status < 300) wrong(key, severity, `Allowed: ${title}`, '401 or 403', `${r.status} ${r.body.slice(0, 200)}`, { exchange: r.exchange, history: table.history });
  };

  await refused('anon-read', 'read a game with no token', null, 'GET', game);
  await refused('anon-roll', 'roll with no token', null, 'POST', `${game}/actions/roll`);
  for (const [label, header] of [['empty', ''], ['garbage', 'Bearer garbage'], ['another scheme', 'Basic YTpi'], ['player id as token', `Bearer ${a.id}`], ['only "Bearer"', 'Bearer ']] as const) {
    await refused(`bad-${label}`, `use a token that is ${label}`, null, 'GET', '/api/v1/me', { authorization: header });
  }
  await refused('bare-token', 'send the token without the "Bearer" scheme', null, 'GET', '/api/v1/me', { authorization: a.token }, undefined, 'low');
  await refused('outsider-roll', 'roll in a game you have not joined', outsider, 'POST', `${game}/actions/roll`);
  await refused('outsider-trade', 'trade in a game you have not joined', outsider, 'POST', `${game}/trades`, {}, { toPlayerId: a.id, receive: { cash: 100 } });
  await refused('outsider-leave', 'leave a game you have not joined', outsider, 'POST', `${game}/leave`);
  await refused('late-join', 'join a game that has started', outsider, 'POST', `${game}/players`, {}, { piece: 'car' });
  await refused('start-route', 'start a game by hand', a, 'POST', `${game}/actions/start`, {}, undefined, 'high');
  for (const path of ['overview', 'games', 'players']) await refused(`admin-player:${path}`, `open /admin/${path} with a player token`, a, 'GET', `/api/v1/admin/${path}`);
  for (const path of [`games/${table.id}/abort`, `games/${table.id}/delete`, `players/${a.id}/remove`, 'leaderboard/clear', 'server/restart']) {
    await refused(`admin-anon:${path.replace(/[0-9a-f-]{36}/, ':id')}`, `POST /admin/${path.replace(/[0-9a-f-]{36}/, ':id')} without an organiser login`, path.startsWith('players') ? null : a, 'POST', `/api/v1/admin/${path}`, {}, { scope: 'all' });
  }
  await refused('admin-default', 'log in as organiser with the default password after a custom one is set', null, 'POST', '/api/v1/admin/login', {}, { password: 'monopoly' });

  // Nobody's secret token should ever show up in something another player can read.
  for (const path of [game, `${game}/events`, '/api/v1/games', '/api/v1/rooms', '/api/v1/leaderboard?scope=all']) {
    const r = await s.call(outsider, 'look for another player’s token', 'GET', path, { table });
    if (table.actors.some((x) => r.body.includes(x.token))) wrong(`leak:${path.replace(table.id, ':id')}`, 'critical', 'A secret token is shown to other players', 'tokens never appear', path, { exchange: r.exchange });
    if (/"drawPile"/.test(r.body)) wrong(`deck:${path.replace(table.id, ':id')}`, 'high', 'The order of a card deck is visible', 'only deck sizes', path, { exchange: r.exchange });
  }

  // A replaced token must stop working at once.
  const fresh = await s.call(outsider, 'replace the token', 'POST', '/api/v1/me/token');
  const next = (fresh.json as { token?: string } | undefined)?.token;
  if (next) {
    s.secret(next, `${outsider.name}(new)`);
    await refused('old-token', 'use a token after replacing it', outsider, 'GET', '/api/v1/me');
  }

  // Names that look like one that is taken.
  const taken = await s.register('Zed');
  const lookalikes: [string, string][] = [
    ['exact', taken.name], ['upper case', taken.name.toUpperCase()], ['extra spaces', `  ${taken.name}  `], ['full-width letters', taken.name.replace('Z', 'Ｚ')],
    ['a zero-width space', taken.name.replace('Z', 'Z​')], ['a soft hyphen', taken.name.replace('Z', 'Z­')], ['a Cyrillic e', taken.name.replace('e', 'е')],
  ];
  for (const [label, name] of lookalikes) {
    const r = await s.call(null, `register a copy of a name using ${label}`, 'POST', '/api/v1/register', { body: { name } });
    if (r.status === 201) wrong(`name:${label}`, label === 'exact' ? 'critical' : 'medium', `A look-alike name was registered (${label})`, '409 NAME_TAKEN', `"${name}" next to "${taken.name}"`, { exchange: r.exchange });
  }
  for (const [label, name] of [['only invisible characters', '​​'], ['control characters', 'a\u0000b\u0007'], ['a right-to-left override', '‮evil'], ['a new line', 'a\nb'], ['the name of a built-in bot', 'Bot Ada']] as const) {
    const r = await s.call(null, `register a name with ${label}`, 'POST', '/api/v1/register', { body: { name } });
    if (r.status === 201) wrong(`odd-name:${label}`, label.includes('bot') ? 'info' : 'low', `A name with ${label} was accepted`, '400 VALIDATION_ERROR', JSON.stringify(name), { exchange: r.exchange });
  }

  // Many identical registrations at the same moment.
  const race = await Promise.all(Array.from({ length: 10 }, () => s.call(null, 'register one name 10 times at once', 'POST', '/api/v1/register', { body: { name: 'racer-one' } })));
  const won = race.filter((r) => r.status === 201).length;
  if (won > 1) wrong('name-race', 'critical', `One name was registered ${won} times at once`, 'exactly one', String(won), { exchange: race[0]!.exchange });

  // One player, one game, even when asking for many at once.
  const greedy = await s.register('greedy');
  const rooms: string[] = [];
  for (let i = 0; i < 5; i++) {
    const made = await s.call(a, 'create a spare room', 'POST', '/api/v1/games', { body: {} });
    if (isView(made.json)) rooms.push(made.json.state.id);
  }
  const joins = await Promise.all([
    ...rooms.map((id) => s.call(greedy, 'join 5 rooms and quick-join, all at once', 'POST', `/api/v1/games/${id}/players`, { body: { piece: 'car' } })),
    s.call(greedy, 'join 5 rooms and quick-join, all at once', 'POST', '/api/v1/rooms/quick-join', { body: { piece: 'car' } }),
  ]);
  const seated = new Set(joins.filter((r) => r.status < 300 && isView(r.json)).map((r) => (r.json as { state: { id: string } }).state.id));
  if (seated.size > 1) wrong('two-games', 'critical', `One player got into ${seated.size} games at once`, 'one unfinished game per player', [...seated].join(', '), { exchange: joins[0]!.exchange });

  // A full room must stay full when many arrive together.
  const room = await s.call(a, 'create a two-seat room', 'POST', '/api/v1/games', { body: { maxPlayers: 2 } });
  if (isView(room.json)) {
    const crowd: Actor[] = [];
    for (let i = 0; i < 6; i++) crowd.push(await s.register('crowd'));
    const id = room.json.state.id;
    await Promise.all(crowd.map((c) => s.call(c, '6 players join a 2-seat room at once', 'POST', `/api/v1/games/${id}/players`, { body: { piece: 'car' } })));
    const after = await send(s.engine.port, 'GET', `/api/v1/games/${id}`, { authorization: `Bearer ${a.token}` }, null);
    const count = isView(after.json) ? after.json.state.players.length : 0;
    if (count > 2) wrong('overfull', 'critical', `A 2-seat room holds ${count} players`, '2', String(count), {});
  }

  // Practice rooms: bots must not be impersonated or joined into.
  const solo = await s.register('solo');
  const sandbox = await s.call(solo, 'create a practice room', 'POST', '/api/v1/games', { body: { sandbox: true, botDelayMs: 10_000 } });
  if (isView(sandbox.json)) {
    const id = sandbox.json.state.id;
    const joined = await s.call(solo, 'join the practice room', 'POST', `/api/v1/games/${id}/players`, { body: { piece: 'car' } });
    const bot = isView(joined.json) ? joined.json.state.players.find((p) => p.id !== solo.id) : undefined;
    if (bot) await refused('bot-token', 'use a bot’s id as a token', null, 'GET', '/api/v1/me', { authorization: `Bearer ${bot.id}` });
  }
}
