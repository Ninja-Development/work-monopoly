import { describe, expect, it } from 'vitest';
import { seededRandom } from '../../src/engine/index.js';
import { buildApp } from '../../src/api/server.js';
import { FAST, joinAs, newGame, registerPlayer, viewGame } from './helpers.js';

describe('API', () => {
  it('plays a game start -> roll -> end turn over HTTP', async () => {
    const app = buildApp({ random: seededRandom(1) });
    const created = (await newGame(app, FAST));
    const id = created.state.id;

    const join = (name: string, piece: string) => joinAs(app, id, name, piece);
    const ann = await join('Ann', 'dog');
    await join('Bob', 'car');

    const auth = { authorization: `Bearer ${ann.playerToken}` };
    const post = (path: string) => app.inject({ method: 'POST', url: `/api/v1/games/${id}/actions/${path}`, headers: auth });

    const roll = await post('roll');
    expect(roll.statusCode).toBe(200);
    expect(roll.json().events[0].type).toBe('dice_rolled');
    // Landing may offer a purchase first; buy it if so, then end the turn.
    if (roll.json().availableActions[ann.playerId].includes('buy_property')) {
      expect((await post('buy-property')).statusCode).toBe(200);
    }
    expect((await post('end-turn')).statusCode).toBe(200);

    // Now it is Bob's turn, so Ann is rejected with the standard error shape
    const rejected = await post('roll');
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json().error.code).toBe('NOT_YOUR_TURN');
  });

  it('returns 404 for unknown games and 401 without a token', async () => {
    const app = buildApp();
    const who = await registerPlayer(app);
    expect((await app.inject({ url: '/api/v1/games/nope', headers: who.headers })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/v1/games/nope/actions/roll' })).statusCode).toBe(401);
  });
});

describe('API auctions', () => {
  it('runs a declined property through an auction over HTTP', async () => {
    const { fixedDice } = await import('../helpers.js');
    const app = buildApp({ random: fixedDice(1, 2) }); // Ann rolls to Baltic Avenue
    const id = (await newGame(app, FAST)).state.id;
    const join = (name: string, piece: string) => joinAs(app, id, name, piece);
    const ann = await join('Ann', 'dog');
    const bob = await join('Bob', 'car');
    const post = (who: { playerToken: string }, path: string, payload?: object) =>
      app.inject({ method: 'POST', url: `/api/v1/games/${id}/actions/${path}`, headers: { authorization: `Bearer ${who.playerToken}` }, payload });

    await post(ann, 'roll');
    const declined = await post(ann, 'decline-property');
    expect(declined.json().state.phase).toBe('auction');
    expect(declined.json().availableActions[bob.playerId]).toEqual(['auction_bid', 'auction_pass', 'propose_trade', 'leave_game']);

    expect((await post(bob, 'auction/bid', { amount: 0 })).statusCode).toBe(400);
    expect((await post(ann, 'auction/bid', { amount: 10 })).json().error.code).toBe('NOT_YOUR_TURN');
    expect((await post(bob, 'auction/bid', { amount: 25 })).statusCode).toBe(200);
    const done = await post(ann, 'auction/pass');
    expect(done.json().events.at(-1)).toMatchObject({ type: 'auction_won', playerId: bob.playerId, amount: 25 });
    expect(done.json().state.phase).toBe('awaiting_end_turn');
  });
});

describe('API property management', () => {
  it('returns a precise error for an illegal management action', async () => {
    const app = buildApp();
    const id = (await newGame(app, FAST)).state.id;
    const ann = await joinAs(app, id, 'Ann', 'dog');
    await joinAs(app, id, 'Bob', 'car');
    const headers = ann.headers;
    const res = await app.inject({ method: 'POST', url: `/api/v1/games/${id}/actions/build`, headers, payload: { spaceIndex: 1 } });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('NOT_OWNER');
    const view = await viewGame(app, id, ann);
    expect(view.actionTargets[ann.playerId]).toEqual({});
  });
});

describe('API card decks', () => {
  it('hides the draw order from clients, showing only deck sizes', async () => {
    const app = buildApp();
    const created = (await newGame(app, FAST));
    expect(created.state.decks).toEqual({
      chance: { cardsInDrawPile: 16, jailCardHolder: null },
      community_chest: { cardsInDrawPile: 16, jailCardHolder: null },
    });
    expect(JSON.stringify(created)).not.toContain('chance_boardwalk');
  });
});

describe('API trades', () => {
  async function twoPlayers() {
    const app = buildApp();
    const id = (await newGame(app, FAST)).state.id;
    const join = (name: string, piece: string) => joinAs(app, id, name, piece);
    const ann = await join('Ann', 'dog');
    const bob = await join('Bob', 'car');
    const headers = (who: { playerToken: string }) => ({ authorization: `Bearer ${who.playerToken}` });
    return { app, id, ann, bob, headers };
  }

  it('proposes, accepts and rejects trades over HTTP, with the standard error shape', async () => {
    const { app, id, ann, bob, headers } = await twoPlayers();
    const propose = (payload: object) =>
      app.inject({ method: 'POST', url: `/api/v1/games/${id}/trades`, headers: headers(ann), payload });

    // Bob can answer even though it is Ann's turn; the view lists the action for him
    const created = await propose({ toPlayerId: bob.playerId, give: { cash: 100 } });
    expect(created.statusCode).toBe(201);
    const tradeId = created.json().state.trades[0].id;
    expect(created.json().availableActions[bob.playerId]).toEqual(['propose_trade', 'accept_trade', 'reject_trade', 'leave_game']);

    const respond = (who: typeof ann, action: string, trade = tradeId) =>
      app.inject({ method: 'POST', url: `/api/v1/games/${id}/trades/${trade}/${action}`, headers: headers(who) });

    const wrongPlayer = await respond(ann, 'accept');
    expect(wrongPlayer.statusCode).toBe(422);
    expect(wrongPlayer.json().error.code).toBe('INVALID_TRADE');
    expect((await respond(bob, 'accept', 'trade-99')).statusCode).toBe(404);

    const accepted = await respond(bob, 'accept');
    expect(accepted.statusCode).toBe(200);
    const players = accepted.json().state.players;
    expect(players.find((p: { id: string }) => p.id === bob.playerId).cash).toBe(1600);
    expect(players.find((p: { id: string }) => p.id === ann.playerId).cash).toBe(1400);

    const second = await propose({ toPlayerId: bob.playerId, give: { cash: 10 } });
    const rejected = await respond(bob, 'reject', second.json().state.trades[0].id);
    expect(rejected.json().events[0].type).toBe('trade_rejected');
  });

  it('accepts an optional unmortgage list when answering a trade or paying a debt', async () => {
    const { app, id, ann, bob, headers } = await twoPlayers();
    const created = await app.inject({
      method: 'POST', url: `/api/v1/games/${id}/trades`, headers: headers(ann), payload: { toPlayerId: bob.playerId, give: { cash: 10 } },
    });
    const tradeId = created.json().state.trades[0].id;
    const accept = (payload?: object) =>
      app.inject({ method: 'POST', url: `/api/v1/games/${id}/trades/${tradeId}/accept`, headers: headers(bob), payload });
    expect((await accept({ unmortgage: ['x'] })).statusCode).toBe(400);
    expect((await accept({ unmortgage: [] })).statusCode).toBe(200);
    // pay-debt takes the same optional body; with no debt it is refused by the engine, not the validator.
    const pay = await app.inject({ method: 'POST', url: `/api/v1/games/${id}/actions/pay-debt`, headers: headers(ann), payload: { unmortgage: [5] } });
    expect(pay.statusCode).toBe(422);
    expect((await app.inject({ method: 'POST', url: `/api/v1/games/${id}/actions/pay-debt`, headers: headers(ann), payload: { unmortgage: 'no' } })).statusCode).toBe(400);
  });

  it('validates the request body and the trade itself', async () => {
    const { app, id, ann, bob, headers } = await twoPlayers();
    const post = (payload: object) =>
      app.inject({ method: 'POST', url: `/api/v1/games/${id}/trades`, headers: headers(ann), payload });
    expect((await post({ give: { cash: 10 } })).statusCode).toBe(400); // no recipient
    expect((await post({ toPlayerId: bob.playerId, give: { cash: -5 } })).statusCode).toBe(400);
    const empty = await post({ toPlayerId: bob.playerId });
    expect(empty.statusCode).toBe(422);
    expect(empty.json().error.code).toBe('INVALID_TRADE');
  });
  it('decides who goes first by a roll-off, announced in the feed, unless the room switches it off', async () => {
    const app = buildApp({ random: seededRandom(7) });
    const id = (await newGame(app, { startCountdownSeconds: 0, maxPlayers: 2, turnSeconds: 0, debtSeconds: 0 })).state.id as string;
    const ann = await joinAs(app, id, 'Ann', 'dog');
    const bob = await joinAs(app, id, 'Bob', 'car');
    const state = (await viewGame(app, id, ann)).state;
    expect(state.options.rollOffForFirstTurn).toBe(true);
    const feed = (await app.inject({ url: `/api/v1/games/${id}/events`, headers: ann.headers })).json().events as { event: { type: string; firstPlayerId?: string } }[];
    const types = feed.map((e) => e.event.type);
    expect(types.indexOf('turn_order_decided')).toBe(types.indexOf('game_started') + 1);
    const decided = feed.find((e) => e.event.type === 'turn_order_decided')!.event;
    expect(state.players[state.currentPlayerIndex].id).toBe(decided.firstPlayerId);
    expect([ann.playerId, bob.playerId]).toContain(decided.firstPlayerId);

    const off = (await newGame(app, { ...FAST, rollOffForFirstTurn: false })).state.id as string;
    const a2 = await joinAs(app, off, 'Cat', 'dog');
    await joinAs(app, off, 'Dan', 'car');
    const s2 = (await viewGame(app, off, a2)).state;
    expect(s2.players[s2.currentPlayerIndex].id).toBe(a2.playerId);
  });
});
