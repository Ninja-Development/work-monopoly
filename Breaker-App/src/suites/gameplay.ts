// Plays many whole games with random and hostile moves, checking the rules after every step.
import { checkState } from '../oracle/invariants.js';
import { MANAGEMENT, mayManage } from '../oracle/legality.js';
import { PROPERTIES, groupOf } from '../oracle/rulebook.js';
import { ROUTES, type Actor, type Session, type Table } from '../session.js';

const EMPTY = { cash: 0, properties: [] as number[], jailCards: [] as string[] };
const DECKS = ['chance', 'community_chest'];

export async function gameplay(s: Session, config: { games: number; steps: number }, progress: (note: string) => void): Promise<void> {
  for (let g = 1; g <= config.games; g++) {
    const players = 2 + s.int(3);
    const options = {
      startingCash: s.pick([1, 60, 250, 800, 1500, 1500, 5000, 100_000]),
      freeParkingJackpot: s.chance(0.3),
      auctionsEnabled: s.chance(0.85),
      rollOffForFirstTurn: s.chance(0.7),
    };
    const table = await s.table(players, options);
    for (let step = 0; step < config.steps && table.view.state.phase !== 'finished'; step++) {
      if (step % 25 === 0) progress(`game ${g} of ${config.games}, step ${step}`);
      if (s.chance(0.35)) await illegalMove(s, table);
      if (s.chance(0.12)) await trade(s, table);
      // Building auctions are rare and fragile, so people walk out of them far more often.
      const building = table.view.state.auction && table.view.state.auction.kind !== 'property';
      if (s.chance(building ? 0.25 : 0.004)) await leave(s, table);
      if (!(await legalMove(s, table))) break;
    }
    if (table.view.state.phase === 'finished') await afterTheEnd(s, table);
  }
}

const actorOf = (table: Table, id: string) => table.actors.find((a) => a.id === id)!;

/** Plays one move. False when the game is stuck and nothing more can be done with it. */
async function legalMove(s: Session, table: Table): Promise<boolean> {
  const view = table.view;
  const state = view.state;
  if (state.phase === 'finished') return true;

  // Property management by anyone: build eagerly, so that hotels and shortages happen.
  const managing: [Actor, string, number][] = [];
  for (const actor of table.actors) {
    for (const action of MANAGEMENT) {
      const weight = action === 'build' ? 12 : action === 'unmortgage_property' ? 2 : 1;
      for (const space of view.actionTargets[actor.id]?.[action] ?? []) for (let i = 0; i < weight; i++) managing.push([actor, action, space]);
    }
  }
  if (managing.length > 0 && s.chance(0.3)) {
    const [actor, action, spaceIndex] = s.pick(managing);
    const reply = await s.act(table, actor, action, { spaceIndex });
    if (reply.status >= 400) listedButRefused(s, table, action, reply);
    return true;
  }

  const choices: [Actor, string][] = [];
  for (const actor of table.actors) {
    for (const action of view.availableActions[actor.id] ?? []) if (action in ROUTES && !MANAGEMENT.includes(action as never)) choices.push([actor, action]);
  }
  if (choices.length === 0) {
    s.fail({ key: `stuck:${state.phase}`, severity: 'critical', category: 'invalid state', title: `The game is stuck in ${state.phase}: nobody can act`, expected: 'someone has a move', actual: JSON.stringify(view.availableActions) }, 'play on', { history: table.history, before: state });
    return false;
  }
  const preferred = choices.filter(([, a]) => (a === 'buy_property' ? s.chance(0.85) : a === 'auction_bid' ? s.chance(0.6) : a === 'declare_bankruptcy' ? s.chance(0.1) : a !== 'decline_property' || s.chance(0.3)));
  const [actor, action] = s.pick(preferred.length > 0 ? preferred : choices);
  let body: unknown;
  if (action === 'auction_bid') {
    const cash = state.players.find((p) => p.id === actor.id)!.cash;
    const high = state.auction!.highBid;
    body = { amount: s.chance(0.05) ? cash : Math.min(cash, high + 1 + s.int(120)) };
  }
  // The same request several times at once: only one may count.
  if (['buy_property', 'decline_property', 'end_turn', 'auction_pass', 'pay_debt', 'declare_bankruptcy', 'auction_bid'].includes(action) && s.chance(0.05)) {
    await burst(s, table, actor, action, body);
    return true;
  }
  const reply = await s.act(table, actor, action, body);
  if (reply.status >= 400) listedButRefused(s, table, action, reply);
  return true;
}

function listedButRefused(s: Session, table: Table, action: string, reply: Awaited<ReturnType<Session['act']>>): void {
  const code = (reply.json as { error?: { code?: string } } | undefined)?.error?.code;
  s.fail({ key: `refused:${action}:${code}`, severity: 'high', category: 'legal move refused', title: `${action} was offered and then refused (${code})`, expected: 'accepted, because the engine listed it', actual: reply.body.slice(0, 400) }, `${action}, as offered`, { exchange: reply.exchange, history: table.history, before: table.view.state });
}

async function burst(s: Session, table: Table, actor: Actor, action: string, body: unknown): Promise<void> {
  const trying = `send ${action} 6 times at once`;
  const before = table.view.state;
  const replies = await Promise.all(Array.from({ length: 6 }, () => s.call(actor, trying, 'POST', `/api/v1/games/${table.id}/${ROUTES[action]}`, { body, table })));
  const won = replies.filter((r) => r.status < 300);
  const known = new Set(checkState(table.view).map((p) => p.key));
  const view = await s.refresh(table);
  // The pass or payment that changes the game may be one of these, so judge where they left it.
  for (const problem of checkState(view)) if (!known.has(problem.key)) s.fail(problem, trying, { exchange: won[0]?.exchange, history: table.history, before, after: view.state });
  // With another auction queued, or one that opens straight after, a second pass or bid lands in the new one and is legitimate.
  const nextAuction = action.startsWith('auction') && (before.pendingAuctions.length > 0 || won.length === 0);
  if (won.length > 1 && !nextAuction) {
    s.fail({ key: `burst:${action}`, severity: 'critical', category: 'concurrency', title: `${action} succeeded ${won.length} times when sent at once`, expected: 'at most one success', actual: won.map((r) => r.body.slice(0, 150)).join(' | ') }, trying, { exchange: won[0]!.exchange, history: table.history, before, after: table.view.state });
  }
}

/** Moves the rules forbid in this exact state. */
async function illegalMove(s: Session, table: Table): Promise<void> {
  const state = table.view.state;
  if (state.phase === 'lobby' || state.phase === 'finished') return;
  const actor = s.pick(table.actors);
  const player = state.players.find((p) => p.id === actor.id)!;
  const base = `/api/v1/games/${table.id}`;
  const roll = s.int(5);

  if (roll === 0) {
    // A turn action this player has not been offered.
    const offered = table.view.availableActions[actor.id] ?? [];
    const action = s.pick(Object.keys(ROUTES).filter((a) => !MANAGEMENT.includes(a as never) && !offered.includes(a)));
    const body = action === 'auction_bid' ? { amount: 1 + s.int(500) } : undefined;
    const why = player.bankrupt ? 'bankrupt player' : state.players[state.currentPlayerIndex]?.id === actor.id ? 'the current player' : 'a player out of turn';
    return s.forbidden(table, actor, action, `${base}/${ROUTES[action]}`, body, `${action} in ${state.phase} by ${why}`);
  }
  if (roll === 1 || roll === 2) {
    // Property management the rules do not allow, mostly on their own property.
    const action = s.pick(MANAGEMENT);
    const own = state.properties.filter((p) => p.ownerId === actor.id).map((p) => p.spaceIndex);
    const spaceIndex = own.length > 0 && s.chance(0.8) ? s.pick(own) : s.int(40);
    if (mayManage(state, actor.id, action, spaceIndex)) return;
    return s.forbidden(table, actor, action, `${base}/${ROUTES[action]}`, { spaceIndex }, `${action} on space ${spaceIndex} against the rules (${state.phase})`);
  }
  if (roll === 3 && state.auction && state.auction.currentBidderId === actor.id) {
    const amount = s.pick([state.auction.highBid, 0, -50, player.cash + 1, state.auction.highBid + 0.5, 1e12]);
    const kind = amount > player.cash ? 'more than they have' : 'not above the current bid or not a whole number';
    return s.forbidden(table, actor, 'auction_bid', `${base}/actions/auction/bid`, { amount }, `a bid ${kind}`);
  }
  return badTrade(s, table, actor);
}

async function badTrade(s: Session, table: Table, actor: Actor): Promise<void> {
  const state = table.view.state;
  const me = state.players.find((p) => p.id === actor.id)!;
  const others = state.players.filter((p) => p.id !== actor.id && !p.bankrupt);
  if (others.length === 0 || me.bankrupt) return;
  const other = s.pick(others);
  const notMine = PROPERTIES.map((p) => p.index).filter((i) => state.properties.find((q) => q.spaceIndex === i)!.ownerId !== actor.id);
  const built = state.properties.filter((q) => q.ownerId === actor.id && groupOf(PROPERTIES.find((p) => p.index === q.spaceIndex)!).some((g) => state.properties.find((x) => x.spaceIndex === g.index)!.buildings > 0));
  const notHeld = DECKS.filter((d) => state.decks[d]!.jailCardHolder !== actor.id);
  const cases: [string, Record<string, unknown>][] = [
    ['offering more cash than they have', { toPlayerId: other.id, give: { ...EMPTY, cash: me.cash + 1 } }],
    ['asking for more cash than the other has', { toPlayerId: other.id, receive: { ...EMPTY, cash: other.cash + 1 } }],
    ['trading with themselves', { toPlayerId: actor.id, give: { ...EMPTY, cash: 1 } }],
    ['trading with a player who does not exist', { toPlayerId: 'nobody', give: { ...EMPTY, cash: 1 } }],
    ['an empty trade', { toPlayerId: other.id }],
    ['negative cash', { toPlayerId: other.id, give: { ...EMPTY, cash: -100 } }],
    ['fractional cash', { toPlayerId: other.id, give: { ...EMPTY, cash: 0.5 } }],
  ];
  if (notMine.length > 0) cases.push(['giving a property they do not own', { toPlayerId: other.id, give: { ...EMPTY, properties: [s.pick(notMine)] } }]);
  if (built.length > 0) cases.push(['trading a street whose colour set has buildings', { toPlayerId: other.id, give: { ...EMPTY, properties: [s.pick(built).spaceIndex] } }]);
  if (notHeld.length > 0) cases.push(['giving a jail card they do not hold', { toPlayerId: other.id, give: { ...EMPTY, jailCards: [s.pick(notHeld)] } }]);
  const free = state.properties.filter((q) => q.ownerId === actor.id);
  if (free.length > 0) {
    const i = s.pick(free).spaceIndex;
    cases.push(['listing the same property twice', { toPlayerId: other.id, give: { ...EMPTY, properties: [i, i] } }]);
  }
  const [why, body] = s.pick(cases);
  await s.forbidden(table, actor, 'propose_trade', `/api/v1/games/${table.id}/trades`, body, `a trade ${why}`);

  // Answering someone else's offer.
  const offer = table.view.state.trades.find((t) => t.toId !== actor.id);
  if (offer) await s.forbidden(table, actor, 'accept_trade', `/api/v1/games/${table.id}/trades/${offer.id}/accept`, undefined, 'accepting a trade offered to someone else');
  const theirs = table.view.state.trades.find((t) => t.fromId !== actor.id);
  if (theirs) await s.forbidden(table, actor, 'cancel_trade', `/api/v1/games/${table.id}/trades/${theirs.id}/cancel`, undefined, 'withdrawing another player’s trade');
}

/** A sensible trade, mostly to build colour sets so the later rules get exercised. */
async function trade(s: Session, table: Table): Promise<void> {
  const state = table.view.state;
  if (state.phase === 'lobby' || state.phase === 'finished') return;
  const pending = state.trades[0];
  if (pending && s.chance(0.5)) {
    const to = actorOf(table, pending.toId);
    const answer = s.pick(['accept', 'accept', 'reject']);
    await s.change(table, to, `${answer}_trade`, `/api/v1/games/${table.id}/trades/${pending.id}/${answer}`, undefined, `${answer} a pending trade`);
    return;
  }
  const active = state.players.filter((p) => !p.bankrupt);
  const receiver = s.pick(active);
  const wanted = state.properties.filter((q) => {
    const space = PROPERTIES.find((p) => p.index === q.spaceIndex)!;
    const group = groupOf(space);
    return q.ownerId && q.ownerId !== receiver.id && group.some((g) => state.properties.find((x) => x.spaceIndex === g.index)!.ownerId === receiver.id);
  });
  const target = wanted.length > 0 ? s.pick(wanted) : s.pick(state.properties.filter((q) => q.ownerId && q.ownerId !== receiver.id).concat(state.properties.slice(0, 1)));
  if (!target.ownerId || target.ownerId === receiver.id) return;
  const jail = DECKS.filter((d) => state.decks[d]!.jailCardHolder === target.ownerId);
  const body = {
    toPlayerId: receiver.id,
    give: { ...EMPTY, properties: [target.spaceIndex], jailCards: s.chance(0.5) ? jail : [] },
    receive: { ...EMPTY, cash: s.int(Math.min(receiver.cash, 200) + 1) },
    ...(target.mortgaged && s.chance(0.3) ? {} : {}),
  };
  const reply = await s.change(table, actorOf(table, target.ownerId), 'propose_trade', `/api/v1/games/${table.id}/trades`, body, 'propose a trade');
  const made = table.view.state.trades.at(-1);
  if (reply.status === 201 && made && s.chance(0.85)) {
    const mortgaged = target.mortgaged && s.chance(0.4);
    await s.change(table, actorOf(table, made.toId), 'accept_trade', `/api/v1/games/${table.id}/trades/${made.id}/accept`, mortgaged ? { unmortgage: [target.spaceIndex] } : undefined, 'accept that trade');
  }
}

async function leave(s: Session, table: Table): Promise<void> {
  const active = table.view.state.players.filter((p) => !p.bankrupt);
  if (table.view.state.phase === 'finished' || active.length === 0) return;
  const actor = actorOf(table, s.pick(active).id);
  const base = `/api/v1/games/${table.id}/leave`;
  const asked = await s.call(actor, 'ask to leave', 'POST', base, { table });
  const code = (asked.json as { confirmationCode?: string } | undefined)?.confirmationCode;
  if (!code) return;
  const someoneElse = s.pick(table.actors.filter((a) => a !== actor));
  await s.forbidden(table, someoneElse, 'leave_game', `${base}/confirm`, { confirmationCode: code }, 'leaving with another player’s confirmation code', 'high');
  await s.change(table, actor, 'leave_game', `${base}/confirm`, { confirmationCode: code }, 'leave the game');
  await s.forbidden(table, actor, 'leave_game', `${base}/confirm`, { confirmationCode: code }, 'reusing a confirmation code', 'high');
}

async function afterTheEnd(s: Session, table: Table): Promise<void> {
  const actor = s.pick(table.actors);
  for (const [action, path] of Object.entries(ROUTES)) {
    const body = action === 'auction_bid' ? { amount: 5 } : /mortgage|build/.test(action) ? { spaceIndex: 1 } : undefined;
    await s.forbidden(table, actor, action, `/api/v1/games/${table.id}/${path}`, body, `${action} after the game is over`);
  }
  await s.forbidden(table, actor, 'propose_trade', `/api/v1/games/${table.id}/trades`, { toPlayerId: table.actors.find((a) => a !== actor)!.id, give: { cash: 1 } }, 'trading after the game is over');
}
