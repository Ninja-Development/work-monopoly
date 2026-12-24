import { describe, expect, it } from 'vitest';
import { seededRandom, type ActionType, type RandomSource } from '../../src/engine/index.js';
import { InMemoryGameRepository } from '../../src/store/gameRepository.js';
import { NO_CLOCK, registerPlayer, world, type Registered } from './helpers.js';

/**
 * Whole games played by bots that only use the HTTP API: they read `availableActions` and
 * `actionTargets` from `GET /games/:id` and send each move to its endpoint, the way a real client would.
 * The server's dice and shuffles are seeded, and so are the bots' choices, so a run can be replayed.
 */

/** The endpoint for each action that takes no body. */
const SIMPLE: Partial<Record<ActionType, string>> = {
  roll_dice: 'actions/roll', buy_property: 'actions/buy-property', decline_property: 'actions/decline-property',
  auction_pass: 'actions/auction/pass', pay_jail_fine: 'actions/pay-jail-fine', use_jail_card: 'actions/use-jail-card',
  declare_bankruptcy: 'actions/declare-bankruptcy', end_turn: 'actions/end-turn', pay_debt: 'actions/pay-debt',
};
const WITH_SPACE: Partial<Record<ActionType, string>> = {
  mortgage_property: 'actions/mortgage', unmortgage_property: 'actions/unmortgage', build: 'actions/build', sell_building: 'actions/sell-building',
};

type J = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- parsed JSON from the API under test

async function playOverHttp(seed: number, playerCount: number, { maxSteps = 8000, leaveAtStep = -1 } = {}) {
  const server: RandomSource = seededRandom(seed);
  const bot: RandomSource = seededRandom(seed + 1000);
  const w = world(new InMemoryGameRepository(), 1_000_000, server);
  const names = ['Ann', 'Bob', 'Cy', 'Di'];
  const players: Registered[] = [];
  for (let i = 0; i < playerCount; i++) players.push(await registerPlayer(w.app, names[i]));
  const byId = new Map(players.map((p) => [p.playerId, p]));

  const call = async (who: Registered, method: 'GET' | 'POST', url: string, payload?: object) => {
    const res = await w.app.inject({ method, url: `/api/v1${url}`, headers: who.headers, payload });
    return { status: res.statusCode, body: res.json() as J };
  };
  const created = await call(players[0]!, 'POST', '/games', { maxPlayers: playerCount, startingCash: 300, auctionTurnSeconds: 0, tradeSeconds: 0, ...NO_CLOCK });
  expect(created.status).toBe(201);
  const id: string = created.body.state.id;
  for (const [i, p] of players.entries()) expect((await call(p, 'POST', `/games/${id}/players`, { piece: ['dog', 'hat', 'car', 'boot'][i] })).status).toBe(201);
  const game = () => call(players[0]!, 'GET', `/games/${id}`);

  const stats = { steps: 0, trades: 0, builds: 0, auctions: 0, mortgages: 0, left: false, errors: [] as string[] };
  let previous: string | null = null;

  for (; stats.steps < maxSteps; stats.steps++) {
    const view = (await game()).body;
    const state = view.state;
    // The state a move's response carried is exactly the state a fresh GET shows.
    if (previous !== null) expect(JSON.stringify(state)).toBe(previous);
    expect(state.phase === 'lobby').toBe(false);
    if (state.phase === 'finished') break;

    // Invariants a client could check from the public state alone.
    for (const p of state.players) expect(p.cash).toBeGreaterThanOrEqual(0);
    const built = state.properties.reduce((n: number, s: J) => n + (s.buildings === 5 ? 0 : s.buildings), 0);
    const hotels = state.properties.filter((s: J) => s.buildings === 5).length;
    expect(state.bank.houses).toBe(32 - built);
    expect(state.bank.hotels).toBe(12 - hotels);

    const send = async (who: Registered, action: ActionType, spaceIndex?: number, amount?: number) => {
      const path = SIMPLE[action] ?? WITH_SPACE[action] ?? (action === 'auction_bid' ? 'actions/auction/bid' : null);
      if (!path) throw new Error(`no endpoint for ${action}`);
      const payload = spaceIndex !== undefined ? { spaceIndex } : amount !== undefined ? { amount } : undefined;
      const r = await call(who, 'POST', `/games/${id}/${path}`, payload);
      if (r.status !== 200) throw new Error(`${action} by ${who.playerId} was refused though availableActions offered it: ${r.status} ${JSON.stringify(r.body)}`);
      expect(r.body.events.length).toBeGreaterThan(0);
      expect(r.body.state.eventSeq).toBe(state.eventSeq + r.body.events.length);
      previous = JSON.stringify(r.body.state);
      return r.body as J;
    };
    // Moves that are allowed to fail (a trade made impossible meanwhile): the error must still have the standard shape.
    const attempt = async (who: Registered, url: string, payload?: object) => {
      const r = await call(who, 'POST', url, payload);
      if (r.status === 200 || r.status === 201) {
        previous = JSON.stringify(r.body.state);
        return r.body as J;
      }
      expect(r.body.error.code).toEqual(expect.any(String));
      expect(r.body.error.message).toEqual(expect.any(String));
      stats.errors.push(r.body.error.code);
      return null;
    };

    // Illegal moves are refused with a machine-readable code, and change nothing.
    if (state.phase === 'awaiting_roll' && stats.steps % 25 === 0) {
      const other = players.find((p) => p.playerId !== state.players[state.currentPlayerIndex].id && !state.players.find((s: J) => s.id === p.playerId).bankrupt);
      if (other) {
        const r = await call(other, 'POST', `/games/${id}/actions/roll`);
        expect(r.status).toBe(409);
        expect(r.body.error.code).toBe('NOT_YOUR_TURN');
      }
    }

    // One player quits, through the two-step confirmation.
    if (stats.steps === leaveAtStep && !stats.left) {
      const leaver = players.find((p) => p.playerId !== state.players[state.currentPlayerIndex].id && !state.players.find((s: J) => s.id === p.playerId).bankrupt);
      if (leaver) {
        const ask = await call(leaver, 'POST', `/games/${id}/leave`);
        expect(ask.body.confirmationRequired).toBe(true);
        expect((await game()).body.state.players.find((s: J) => s.id === leaver.playerId).left).toBe(false); // asking changes nothing
        const done = await call(leaver, 'POST', `/games/${id}/leave/confirm`, { confirmationCode: ask.body.confirmationCode });
        expect(done.status).toBe(200);
        previous = JSON.stringify(done.body.state);
        stats.left = true;
        continue;
      }
    }

    const live = state.players.filter((p: J) => !p.bankrupt);

    // Now and then someone answers a pending trade, makes an offer, or manages property.
    const pending = state.trades[0];
    if (pending && bot.int(1, 3) === 1) {
      const to = byId.get(pending.toId)!;
      const verb = bot.int(1, 2) === 1 ? 'accept' : 'reject';
      const r = await attempt(to, `/games/${id}/trades/${pending.id}/${verb}`);
      if (r && verb === 'accept') stats.trades++;
      continue;
    }
    if (bot.int(1, 14) === 1) {
      const me = live[bot.int(0, live.length - 1)];
      const owned = state.properties.filter((s: J) => s.ownerId === me.id);
      const to = live.filter((p: J) => p.id !== me.id)[0];
      if (owned.length > 0 && to) {
        const give = { cash: 0, properties: [owned[bot.int(0, owned.length - 1)].spaceIndex], jailCards: [] };
        await attempt(byId.get(me.id)!, `/games/${id}/trades`, { toPlayerId: to.id, give, receive: { cash: bot.int(1, Math.max(1, Math.min(300, to.cash))), properties: [], jailCards: [] } });
        continue;
      }
    }
    if (bot.int(1, 6) === 1) {
      const me = live[bot.int(0, live.length - 1)];
      const targets: Record<string, number[]> = view.actionTargets[me.id] ?? {};
      const types = Object.keys(targets).filter((t) => targets[t]!.length > 0);
      if (types.length > 0) {
        const type = types[bot.int(0, types.length - 1)] as ActionType;
        const list = targets[type]!;
        const r = await send(byId.get(me.id)!, type, list[bot.int(0, list.length - 1)]);
        if (type === 'build') stats.builds++;
        if (type === 'mortgage_property') stats.mortgages++;
        void r;
        continue;
      }
    }

    // The move the game is waiting for: the bidder, the debtor, or the player whose turn it is.
    const actorId: string = state.phase === 'auction' ? state.auction.currentBidderId : state.phase === 'resolving_debt' ? state.debts[0].debtorId : state.players[state.currentPlayerIndex].id;
    const who = byId.get(actorId)!;
    const options: ActionType[] = view.availableActions[actorId];
    expect(options.length).toBeGreaterThan(0); // never stuck
    const has = (a: ActionType) => options.includes(a);
    const targets: Record<string, number[]> = view.actionTargets[actorId] ?? {};

    // Bots that build whenever they can end games sooner: rents climb until someone cannot pay.
    if (state.phase !== 'resolving_debt' && targets.build?.length && bot.int(1, 4) > 1) {
      await send(who, 'build', targets.build[bot.int(0, targets.build.length - 1)]);
      stats.builds++;
      continue;
    }

    if (state.phase === 'resolving_debt') {
      if (has('pay_debt')) await send(who, 'pay_debt');
      else if (targets.sell_building?.length) await send(who, 'sell_building', targets.sell_building[0]);
      else if (targets.mortgage_property?.length) await send(who, 'mortgage_property', targets.mortgage_property[0]);
      else await send(who, 'declare_bankruptcy');
    } else if (state.phase === 'auction') {
      if (stats.steps > 0 && state.auction.highBid === 0) stats.auctions++;
      const bid = state.auction.highBid + bot.int(1, 60);
      if (has('auction_bid') && bid <= state.players.find((p: J) => p.id === actorId).cash && bot.int(1, 4) > 1) await send(who, 'auction_bid', undefined, bid);
      else await send(who, 'auction_pass');
    } else if (has('buy_property') && bot.int(1, 10) > 1) await send(who, 'buy_property');
    else if (has('decline_property')) await send(who, 'decline_property');
    else if (has('pay_jail_fine') && bot.int(1, 3) === 1) await send(who, 'pay_jail_fine');
    else if (has('roll_dice')) await send(who, 'roll_dice');
    else if (has('end_turn')) await send(who, 'end_turn');
    else throw new Error(`no sensible move among ${options.join(', ')}`);
  }

  const final = (await game()).body.state;
  // Read the whole feed, as a client catching up would.
  const feed: J[] = [];
  for (;;) {
    const page = (await call(players[0]!, 'GET', `/games/${id}/events?after=${feed.length}&limit=500`)).body;
    feed.push(...page.events);
    if (page.events.length < 500) break;
  }
  return { final, feed, stats, players, call, id };
}

describe('whole games over HTTP', () => {
  it.each([
    { seed: 101, players: 2 },
    { seed: 102, players: 3 },
    { seed: 103, players: 4 },
  ])('seed $seed, $players players: bots play to a winner using only the API', { timeout: 120_000 }, async ({ seed, players }) => {
    const { final, feed, stats, call, id, players: ps } = await playOverHttp(seed, players);
    // The games must actually exercise the rules, not just roll and end turns.
    expect(stats.auctions).toBeGreaterThan(0);
    expect(stats.trades).toBeGreaterThan(0);
    expect(stats.builds).toBeGreaterThan(0);
    expect(stats.mortgages).toBeGreaterThan(0);
    expect(final.phase).toBe('finished');
    const alive = final.players.filter((p: J) => !p.bankrupt);
    expect(alive).toHaveLength(1);
    expect(final.winnerId).toBe(alive[0].id);

    // The event feed is complete and ends with the win.
    expect(feed.map((r: J) => r.seq)).toEqual(feed.map((_: J, i: number) => i + 1));
    expect(final.eventSeq).toBe(feed.length);
    expect(feed.at(-1).event).toMatchObject({ type: 'game_over', winnerId: final.winnerId });

    // Nothing more can be done once it is over, and everyone is free to join another game.
    for (const p of ps) {
      const late = await call(p, 'POST', `/games/${id}/actions/roll`);
      expect(late.status).toBe(422);
      expect(late.body.error.code).toBe('INVALID_PHASE');
    }
    expect((await call(ps[0]!, 'GET', '/me')).body.currentGameId ?? null).toBeNull();
  });

  it('a player can leave mid-game through the two-step confirmation and the game still finishes', { timeout: 120_000 }, async () => {
    const { final, stats } = await playOverHttp(104, 3, { leaveAtStep: 60 });
    expect(stats.left).toBe(true);
    expect(final.players.filter((p: J) => p.left)).toHaveLength(1);
    expect(final.phase).toBe('finished');
  });
});
