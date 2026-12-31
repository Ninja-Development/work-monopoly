// What every suite works through: send a request, run the checks on whatever comes back, record it.
import { setTimeout } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { Engine } from './engine.js';
import { send, type Reply } from './http.js';
import type { Exchange, Problem, RunLog } from './log.js';
import { checkState } from './oracle/invariants.js';
import { checkEvent, checkResponse } from './oracle/response.js';
import { checkTransition } from './oracle/transition.js';
import { isView, type Event, type State, type View } from './oracle/view.js';

export interface Actor { name: string; id: string; token: string }
export interface Table { id: string; actors: Actor[]; view: View; history: Exchange[] }
export interface Options { headers?: Record<string, string>; body?: unknown; raw?: string; table?: Table }

export class Stopped extends Error {}

/** The request for each engine action. */
export const ROUTES: Record<string, string> = {
  roll_dice: 'actions/roll', buy_property: 'actions/buy-property', decline_property: 'actions/decline-property',
  auction_bid: 'actions/auction/bid', auction_pass: 'actions/auction/pass', pay_jail_fine: 'actions/pay-jail-fine',
  use_jail_card: 'actions/use-jail-card', declare_bankruptcy: 'actions/declare-bankruptcy', end_turn: 'actions/end-turn',
  pay_debt: 'actions/pay-debt', mortgage_property: 'actions/mortgage', unmortgage_property: 'actions/unmortgage',
  build: 'actions/build', sell_building: 'actions/sell-building',
};

/** `/api/v1/games/abc/trades/trade-1/accept` -> `/games/:id/trades/:id/accept`, so one fault is one finding. */
export const routeOf = (method: string, path: string) =>
  `${method} ${path.split('?')[0]!.replace('/api/v1', '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id').replace(/trade-\d+/g, ':id').slice(0, 60)}`;

let names = 0;

export class Session {
  suite = '';
  private sent = 0;
  private tokens = new Map<string, string>();
  private recent: Exchange[] = [];
  private seedState: number;

  constructor(readonly engine: Engine, readonly log: RunLog, seed: number, private stopRequested: () => boolean = () => false) {
    this.seedState = seed >>> 0;
  }

  /** Seeded, so a run can be repeated. */
  random(): number {
    this.seedState = (this.seedState + 0x6d2b79f5) >>> 0;
    let t = this.seedState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int = (below: number) => Math.floor(this.random() * below);
  pick = <T>(items: readonly T[]): T => items[this.int(items.length)]!;
  chance = (p: number) => this.random() < p;

  private redact(text: string): string {
    for (const [token, name] of this.tokens) if (text.includes(token)) text = text.replaceAll(token, `<token:${name}>`);
    return text;
  }
  secret(token: string, name: string): void {
    this.tokens.set(token, name);
  }

  async call(who: Actor | null, trying: string, method: string, path: string, options: Options = {}): Promise<Reply & { exchange: Exchange }> {
    if (this.stopRequested()) throw new Stopped();
    const headers: Record<string, string> = { ...(who ? { authorization: `Bearer ${who.token}` } : {}), ...(options.body !== undefined || options.raw !== undefined ? { 'content-type': 'application/json' } : {}), ...options.headers };
    const body = options.raw ?? (options.body === undefined ? null : JSON.stringify(options.body));
    const reply = await send(this.engine.port, method, path, headers, body);
    const exchange: Exchange = {
      n: ++this.sent,
      trying,
      who: who?.name ?? 'nobody',
      method,
      path: this.redact(path),
      headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, this.redact(v)])),
      body: body === null ? null : this.redact(body),
      status: reply.status,
      response: this.redact(reply.body.slice(0, 4000)),
      ms: reply.ms,
    };
    this.log.attempt(this.suite, exchange);
    const history = options.table?.history ?? this.recent;
    for (const problem of checkResponse(routeOf(method, path), reply)) {
      if (problem.key !== '5xx') {
        this.fail(problem, trying, { exchange, history });
        continue;
      }
      await setTimeout(20); // the engine's log line arrives just after the response
      const logged = this.engine.takeErrors();
      const cause = /"code":"([A-Z_0-9]+)"/.exec(logged.join())?.[1] ?? /"type":"(\w+)"/.exec(logged.join())?.[1] ?? routeOf(method, path);
      this.fail({ ...problem, key: `5xx:${cause}`, title: `${problem.title}: ${cause}` }, trying, { exchange, history, logged });
    }
    history.push(exchange);
    if (history.length > 30) history.shift();
    if (this.engine.exited) {
      this.fail({ key: `crash:${routeOf(method, path)}`, severity: 'critical', category: 'availability', title: `The engine process died (${routeOf(method, path)})`, expected: 'the engine keeps running', actual: this.engine.exited }, trying, { exchange, history });
      await this.engine.start();
    }
    return Object.assign(reply, { exchange });
  }

  fail(problem: Problem, trying: string, at: { exchange?: Exchange; history?: Exchange[]; before?: State; after?: State; logged?: string[] } = {}): void {
    const serverLog = (at.logged ?? this.engine.takeErrors()).map((l) => this.redact(l));
    this.log.report(problem, () => ({
      suite: this.suite,
      trying,
      exchange: at.exchange,
      history: (at.history ?? this.recent).filter((e) => e !== at.exchange).slice(-12),
      stateBefore: at.before,
      stateAfter: at.after,
      serverLog,
    }));
  }

  async register(label = 'p'): Promise<Actor> {
    const name = `${label}-${++names}`;
    const r = await this.call(null, 'register a player', 'POST', '/api/v1/register', { body: { name } });
    const made = r.json as { playerId: string; token: string } | undefined;
    if (r.status !== 201 || !made) throw new Error(`Registration failed: ${r.status} ${r.body}`);
    this.secret(made.token, name);
    return { name, id: made.playerId, token: made.token };
  }

  /** Timers off, so nothing moves unless a request moves it. */
  static readonly STILL = { turnSeconds: 0, debtSeconds: 0, auctionTurnSeconds: 0, tradeSeconds: 0, forfeitAfterTimeouts: 0, startCountdownSeconds: 600 };

  async table(players: number, options: Record<string, unknown> = {}): Promise<Table> {
    const actors: Actor[] = [];
    for (let i = 0; i < players; i++) actors.push(await this.register());
    const history: Exchange[] = [];
    const table = { id: '', actors, history } as Table;
    const created = await this.call(actors[0]!, 'create a game', 'POST', '/api/v1/games', { body: { ...Session.STILL, maxPlayers: players, ...options }, table });
    if (!isView(created.json)) throw new Error(`Could not create a game: ${created.body}`);
    table.id = created.json.state.id;
    table.view = created.json;
    for (const actor of actors) {
      const joined = await this.call(actor, 'join the game', 'POST', `/api/v1/games/${table.id}/players`, { body: { piece: 'car' }, table });
      if (!isView(joined.json)) throw new Error(`Could not join: ${joined.body}`);
      table.view = joined.json;
    }
    return table;
  }

  async refresh(table: Table): Promise<View> {
    const r = await this.call(table.actors[0]!, 'read the game', 'GET', `/api/v1/games/${table.id}`, { table });
    if (!isView(r.json)) throw new Error(`Could not read the game: ${r.status} ${r.body}`);
    return (table.view = r.json);
  }

  /** Runs every check on a successful change. */
  private observe(table: Table, trying: string, action: string, actorId: string | null, reply: Reply & { exchange: Exchange }, next: View, events: Event[]): void {
    const before = table.view.state;
    const at = { exchange: reply.exchange, history: table.history, before, after: next.state };
    for (const e of events) {
      const what = e.type === 'building_built' && e.buildings === 5 ? 'hotel_built' : e.type;
      this.log.coverage[what] = (this.log.coverage[what] ?? 0) + 1;
      const problem = checkEvent(e);
      if (problem) this.fail(problem, trying, at);
    }
    for (const problem of checkTransition({ before, after: next.state, events, action, actorId })) this.fail(problem, trying, at);
    // Report a broken state once, at the step that broke it.
    const already = new Set(checkState(table.view).map((p) => p.key));
    for (const problem of checkState(next)) if (!already.has(problem.key)) this.fail(problem, trying, at);
    table.view = next;
  }

  /** Sends a change to the game. A success is checked; a refusal must have changed nothing. */
  async change(table: Table, actor: Actor, action: string, path: string, body: unknown, trying: string, raw?: string): Promise<Reply & { exchange: Exchange }> {
    const reply = await this.call(actor, trying, 'POST', path, { body, raw, table });
    const json = reply.json as (View & { events?: Event[] }) | undefined;
    if (reply.status < 300 && isView(json)) {
      this.observe(table, trying, action, actor.id, reply, json, json.events ?? []);
    } else if (reply.status >= 400) {
      await this.unchanged(table, trying, reply.exchange);
    }
    return reply;
  }

  async unchanged(table: Table, trying: string, exchange: Exchange): Promise<void> {
    const before = table.view;
    const r = await send(this.engine.port, 'GET', `/api/v1/games/${table.id}`, { authorization: `Bearer ${table.actors[0]!.token}` }, null);
    if (isView(r.json) && !isDeepStrictEqual(r.json.state, before.state)) {
      this.fail({ key: `changed-on-reject:${routeOf(exchange.method, exchange.path)}`, severity: 'critical', category: 'atomicity', title: `A refused request still changed the game (${routeOf(exchange.method, exchange.path)})`, expected: 'the game is exactly as before', actual: `status ${exchange.status}, game differs` }, trying, { exchange, history: table.history, before: before.state, after: r.json.state });
      table.view = r.json;
    }
  }

  act(table: Table, actor: Actor, action: string, body?: unknown, trying = `${action} by ${actor.name}`) {
    return this.change(table, actor, action, `/api/v1/games/${table.id}/${ROUTES[action]}`, body, trying);
  }

  /** Something the rules forbid: success is the finding. */
  async forbidden(table: Table, actor: Actor, action: string, path: string, body: unknown, why: string, severity: Problem['severity'] = 'critical'): Promise<void> {
    const before = table.view.state;
    const reply = await this.change(table, actor, action, path, body, why);
    if (reply.status < 300) {
      this.fail({ key: `allowed:${why.replace(/\d+/g, 'N')}`, severity, category: 'rule broken', title: `The engine allowed it: ${why}`, expected: 'refused with an error code', actual: `${reply.status}, accepted` }, why, { exchange: reply.exchange, history: table.history, before, after: table.view.state });
    }
  }
}
