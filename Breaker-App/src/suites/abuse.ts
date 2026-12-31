// Flooding, hoarding, rate limits, the organiser's commands mid-game and the clocks.
import { setTimeout as sleep } from 'node:timers/promises';
import { send } from '../http.js';
import { Engine } from '../engine.js';
import { checkState } from '../oracle/invariants.js';
import { checkTransition } from '../oracle/transition.js';
import { isView, type Event } from '../oracle/view.js';
import { Session, type Actor, type Table } from '../session.js';
import type { RunLog } from '../log.js';

const note = (s: Session, key: string, severity: 'critical' | 'high' | 'medium' | 'low' | 'info', category: string, title: string, expected: string, actual: string, at: Parameters<Session['fail']>[2] = {}) =>
  s.fail({ key, severity, category, title, expected, actual }, title, at);

export async function abuse(s: Session, progress: (n: string) => void): Promise<void> {
  progress('flooding one game with trade offers');
  const table = await s.table(2);
  const [a, b] = table.actors as [Actor, Actor];
  let size = 0;
  for (let i = 0; i < 300; i++) {
    const r = await s.call(a, 'open 300 trade offers', 'POST', `/api/v1/games/${table.id}/trades`, { body: { toPlayerId: b.id, give: { cash: 1 } }, table });
    if (r.status !== 201) break;
    size = r.body.length;
  }
  const trades = (await s.refresh(table)).state.trades.length;
  if (trades >= 300) note(s, 'abuse:trades', 'low', 'resource limits', 'There is no limit on open trade offers', 'a cap per player', `${trades} open offers; each action response is now about ${size} characters`, { history: table.history });

  progress('many empty rooms');
  const hoarder = await s.register('hoarder');
  let made = 0;
  for (let i = 0; i < 300; i++) if ((await s.call(hoarder, 'create 300 rooms without joining', 'POST', '/api/v1/games', { body: {} })).status === 201) made++;
  if (made === 300) note(s, 'abuse:rooms', 'info', 'resource limits', 'One player can create rooms without limit (rate limit aside)', 'a cap on unjoined rooms', '300 rooms created');
}

/** The organiser's commands on a game in the middle of play. */
export async function organiser(s: Session): Promise<void> {
  const login = await s.call(null, 'log in as organiser', 'POST', '/api/v1/admin/login', { body: { password: s.engine.adminPassword } });
  const token = (login.json as { token?: string } | undefined)?.token;
  if (!token) return note(s, 'admin:login', 'high', 'organiser', 'The organiser cannot log in', 'a token', login.body);
  const boss: Actor = { name: 'organiser', id: 'organiser', token };
  s.secret(token, 'organiser');
  const asBoss = await s.call(boss, 'use an organiser token on a player route', 'GET', '/api/v1/me');
  if (asBoss.status < 300) note(s, 'admin:as-player', 'high', 'security', 'An organiser token works as a player token', '401', asBoss.body, { exchange: asBoss.exchange });

  const admin = async (table: Table, path: string, body: unknown, trying: string) => {
    const before = table.view;
    const r = await s.call(boss, trying, 'POST', `/api/v1/admin/${path}`, { body, table });
    const json = r.json as { events?: Event[] } | undefined;
    const after = await send(s.engine.port, 'GET', `/api/v1/games/${table.id}`, { authorization: `Bearer ${table.actors[1]!.token}` }, null);
    if (isView(after.json)) {
      for (const problem of checkState(after.json)) note(s, `admin:${problem.key}`, problem.severity, problem.category, `${problem.title} after ${trying}`, problem.expected, problem.actual, { exchange: r.exchange, history: table.history, before: before.state, after: after.json.state });
      if (r.status < 300 && json?.events && before.state.phase !== 'finished') for (const p of checkTransition({ before: before.state, after: after.json.state, events: json.events, action: 'admin', actorId: null })) if (p.category === 'money') note(s, p.key, p.severity, p.category, p.title, p.expected, p.actual, { exchange: r.exchange });
      table.view = after.json;
    }
    return r;
  };
  const rollOnce = async (table: Table) => {
    const state = table.view.state;
    await s.act(table, table.actors.find((x) => x.id === state.players[state.currentPlayerIndex]!.id)!, 'roll_dice');
  };

  const restarted = await s.table(3);
  await rollOnce(restarted);
  await admin(restarted, `games/${restarted.id}/restart`, undefined, 'restart a game mid-turn');
  await admin(restarted, `games/${restarted.id}/abort`, undefined, 'abort that game');
  for (const [path, label] of [['abort', 'abort a finished game'], ['restart', 'restart a finished game']] as const) {
    const r = await admin(restarted, `games/${restarted.id}/${path}`, undefined, label);
    if (r.status < 300) note(s, `admin:${path}-finished`, 'high', 'organiser', `Allowed: ${label}`, 'refused', r.body.slice(0, 200), { exchange: r.exchange });
  }

  const removal = await s.table(3);
  for (let i = 0; i < 4 && removal.view.state.phase === 'awaiting_roll'; i++) await rollOnce(removal);
  const current = removal.view.state.players[removal.view.state.currentPlayerIndex]!.id;
  await admin(removal, `players/${current}/remove`, { ban: true }, 'remove the player whose turn it is');
  const gone = removal.actors.find((x) => x.id === current)!;
  const after = await s.call(gone, 'act with the token of a removed player', 'GET', '/api/v1/me');
  if (after.status < 300) note(s, 'admin:removed-token', 'critical', 'security', 'A removed player’s token still works', '401', after.body, { exchange: after.exchange });
  const again = await s.call(null, 'register a banned name in another case', 'POST', '/api/v1/register', { body: { name: gone.name.toUpperCase() } });
  if (again.status < 300) note(s, 'admin:ban-case', 'high', 'security', 'A banned name can be registered in another case', '403 NAME_BANNED', again.body, { exchange: again.exchange });

  const deleted = await s.table(2);
  await s.call(boss, 'delete a game in play', 'POST', `/api/v1/admin/games/${deleted.id}/delete`);
  const late = await s.call(deleted.actors[0]!, 'act in a deleted game', 'POST', `/api/v1/games/${deleted.id}/actions/roll`);
  if (late.status < 300) note(s, 'admin:deleted', 'critical', 'organiser', 'A deleted game still accepts actions', '404', late.body, { exchange: late.exchange });
  const me = await s.call(deleted.actors[0]!, 'check the seat was freed', 'GET', '/api/v1/me');
  if ((me.json as { activeGameId?: unknown } | undefined)?.activeGameId) note(s, 'admin:ghost-seat', 'high', 'organiser', 'A deleted game still holds its players', 'activeGameId null', me.body, { exchange: me.exchange });
  await s.call(boss, 'log out', 'POST', '/api/v1/admin/logout');
  const stale = await s.call(boss, 'use a logged-out organiser token', 'GET', '/api/v1/admin/overview');
  if (stale.status < 300) note(s, 'admin:logout', 'critical', 'security', 'An organiser token survives logout', '401', stale.body.slice(0, 100), { exchange: stale.exchange });
}

/** One-second clocks: the engine plays absent players' turns, and everything must stay sound. */
export async function clocks(s: Session, progress: (n: string) => void): Promise<void> {
  const tables: Table[] = [];
  for (let i = 0; i < 6; i++) tables.push(await s.table(2 + s.int(3), { turnSeconds: 1, debtSeconds: 1, auctionTurnSeconds: 1, tradeSeconds: 1, forfeitAfterTimeouts: s.pick([0, 3, 6]), startingCash: s.pick([20, 200, 1500]) }));
  const moved = new Map<string, number>();
  for (let round = 0; round < 16; round++) {
    progress(`watching timed games, ${round + 1} of 16`);
    await sleep(900);
    for (const table of tables) {
      const before = table.view;
      if (before.state.phase === 'finished') continue;
      const after = await s.refresh(table);
      const known = new Set(checkState(before).map((p) => p.key));
      for (const p of checkState(after)) if (!known.has(p.key)) note(s, `clock:${p.key}`, p.severity, p.category, `${p.title} (after timeouts)`, p.expected, p.actual, { history: table.history, before: before.state, after: after.state });
      if (after.state.eventSeq !== before.state.eventSeq || !moved.has(table.id)) moved.set(table.id, Date.now());
      if (Date.now() - moved.get(table.id)! > 4000) note(s, `clock:stall:${after.state.phase}`, 'high', 'clocks', `A timed game stopped moving in ${after.state.phase}`, 'the engine acts when time runs out', 'no new events for over 4 seconds', { history: table.history, after: after.state });
      // Act at the last moment, to race the timer.
      const state = after.state;
      const current = table.actors.find((x) => x.id === state.players[state.currentPlayerIndex]?.id);
      if (current && state.phase === 'awaiting_roll' && s.chance(0.4)) await s.call(current, 'roll just as the clock may expire', 'POST', `/api/v1/games/${table.id}/actions/roll`, { table });
    }
  }
}

/** A second engine with small limits, to check they hold. */
export async function limits(log: RunLog, seed: number, stopped: () => boolean): Promise<void> {
  const engine = new Engine(seed, { register: 5, requests: 20, auth: 5 });
  await engine.start();
  const s = new Session(engine, log, seed, stopped);
  s.suite = 'rate limits';
  try {
    const actor = await s.register('limit');
    let ok = 0;
    for (let i = 0; i < 30; i++) if ((await s.call(actor, '30 requests against a limit of 20 a minute', 'GET', '/api/v1/me')).status === 200) ok++;
    if (ok > 20) note(s, 'limit:requests', 'high', 'rate limits', 'The per-player request limit can be exceeded', 'at most 20', String(ok));
    let registered = 1;
    for (let i = 0; i < 10; i++) {
      const r = await s.call(null, 'register past the limit while faking X-Forwarded-For', 'POST', '/api/v1/register', { body: { name: `flood-${i}` }, headers: { 'x-forwarded-for': `10.0.0.${i}` } });
      if (r.status === 201) registered++;
    }
    if (registered > 5) note(s, 'limit:register', 'high', 'rate limits', 'The registration limit can be bypassed', 'at most 5 an hour', String(registered));
    const guesses: number[] = [];
    for (let i = 0; i < 10; i++) guesses.push((await s.call(null, 'guess tokens past the limit', 'GET', '/api/v1/me', { headers: { authorization: `Bearer guess-${i}`, 'x-forwarded-for': `10.1.0.${i}` } })).status);
    if (guesses.at(-1) !== 429) note(s, 'limit:auth', 'high', 'rate limits', 'Token guessing is not locked out', '429 after 5 bad tokens', guesses.join(' '));
    const login = await s.call(null, 'guess the organiser password while locked out', 'POST', '/api/v1/admin/login', { body: { password: 'x' } });
    if (login.status !== 429) note(s, 'limit:admin', 'high', 'rate limits', 'The organiser login ignores the lock-out', '429', String(login.status), { exchange: login.exchange });
  } finally {
    await engine.stop();
  }
}
