import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/api/server.js';
import { seededRandom } from '../../src/engine/index.js';
import { InMemoryGameRepository } from '../../src/store/gameRepository.js';
import { LEAVE_CONFIRMATION_SECONDS } from '../../src/store/gameService.js';
import { joinAs, newGame, registerPlayer, viewGame, type Registered } from './helpers.js';

function setup() {
  const repo = new InMemoryGameRepository();
  let clock = 1_000_000;
  const app = buildApp({ repo, random: seededRandom(1), now: () => clock });
  const post = (who: Registered, url: string, payload?: object) => app.inject({ method: 'POST', url, headers: who.headers, payload });
  return { app, repo, post, tick: (seconds: number) => (clock += seconds * 1000) };
}

describe('leaving a game: ask, then confirm', () => {
  it('first asks "are you sure?" without changing anything', async () => {
    const { app, post } = setup();
    const id = (await newGame(app)).state.id as string;
    const ann = await joinAs(app, id, 'Ann', 'dog');
    await joinAs(app, id, 'Bob', 'car');
    const asked = await post(ann, `/api/v1/games/${id}/leave`);
    expect(asked.statusCode).toBe(200);
    expect(asked.json()).toMatchObject({
      confirmationRequired: true,
      expiresInSeconds: LEAVE_CONFIRMATION_SECONDS,
      inLobby: true,
      forfeits: { cash: 0, properties: [], buildings: 0, getOutOfJailCards: 0 },
      assetsGoTo: null,
      confirmWith: `POST /api/v1/games/${id}/leave/confirm`,
    });
    expect(asked.json().confirmationCode).toMatch(/^[0-9a-f-]{36}$/);
    expect(asked.json().message).toMatch(/removed from this game/);
    // Still seated
    expect((await viewGame(app, id, ann)).state.players).toHaveLength(2);
    expect((await app.inject({ url: '/api/v1/me', headers: ann.headers })).json().activeGameId).toBe(id);
  });

  it('leaves only when the code is sent back, and the code works once', async () => {
    const { app, post } = setup();
    const id = (await newGame(app)).state.id as string;
    const ann = await joinAs(app, id, 'Ann', 'dog');
    await joinAs(app, id, 'Bob', 'car');
    const { confirmationCode } = (await post(ann, `/api/v1/games/${id}/leave`)).json();
    const done = await post(ann, `/api/v1/games/${id}/leave/confirm`, { confirmationCode });
    expect(done.statusCode).toBe(200);
    expect(done.json().events[0]).toMatchObject({ type: 'player_left', playerId: ann.playerId });
    expect(done.json().state.players.map((p: { name: string }) => p.name)).toEqual(['Bob']);
    expect((await app.inject({ url: '/api/v1/me', headers: ann.headers })).json().activeGameId).toBeNull();
    // Replaying the code fails
    const again = await post(ann, `/api/v1/games/${id}/leave/confirm`, { confirmationCode });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('LEAVE_NOT_CONFIRMED');
  });

  it('refuses to leave with no prior request, a wrong code, someone else\'s code, or an old code', async () => {
    const { app, post, tick } = setup();
    const id = (await newGame(app)).state.id as string;
    const ann = await joinAs(app, id, 'Ann', 'dog');
    const bob = await joinAs(app, id, 'Bob', 'car');
    const confirm = (who: Registered, code: string) => post(who, `/api/v1/games/${id}/leave/confirm`, { confirmationCode: code });

    expect((await confirm(ann, 'anything')).json().error.code).toBe('LEAVE_NOT_CONFIRMED'); // never asked
    const annCode = (await post(ann, `/api/v1/games/${id}/leave`)).json().confirmationCode as string;
    expect((await confirm(ann, 'wrong')).statusCode).toBe(409);
    expect((await confirm(bob, annCode)).statusCode).toBe(409); // Bob never asked, and can't use Ann's code
    // Asking again replaces the code: the first stops working
    const second = (await post(ann, `/api/v1/games/${id}/leave`)).json().confirmationCode as string;
    expect(second).not.toBe(annCode);
    expect((await confirm(ann, annCode)).statusCode).toBe(409);
    // A live code stops working once it expires
    tick(LEAVE_CONFIRMATION_SECONDS + 1);
    expect((await confirm(ann, second)).statusCode).toBe(409);
    expect((await viewGame(app, id, ann)).state.players).toHaveLength(2); // nobody left
    // ... but she can ask again and confirm in time
    const fresh = (await post(ann, `/api/v1/games/${id}/leave`)).json().confirmationCode as string;
    tick(LEAVE_CONFIRMATION_SECONDS - 1);
    expect((await confirm(ann, fresh)).statusCode).toBe(200);
  });

  it('validates the confirm body, needs registration, and a seat in the game', async () => {
    const { app, post } = setup();
    const id = (await newGame(app)).state.id as string;
    const ann = await joinAs(app, id, 'Ann', 'dog');
    expect((await post(ann, `/api/v1/games/${id}/leave/confirm`, {})).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave` })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave/confirm`, payload: { confirmationCode: 'x' } })).statusCode).toBe(401);
    const outsider = await registerPlayer(app);
    const res = await post(outsider, `/api/v1/games/${id}/leave`);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('NOT_IN_GAME');
    expect((await post(ann, '/api/v1/games/nope/leave')).statusCode).toBe(404);
  });

  it('lets someone who left a lobby join another game straight away', async () => {
    const { app, post } = setup();
    const a = (await newGame(app)).state.id as string;
    const b = (await newGame(app)).state.id as string;
    const ann = await joinAs(app, a, 'Ann', 'dog');
    const { confirmationCode } = (await post(ann, `/api/v1/games/${a}/leave`)).json();
    await post(ann, `/api/v1/games/${a}/leave/confirm`, { confirmationCode });
    expect((await post(ann, `/api/v1/games/${b}/players`, { piece: 'dog' })).statusCode).toBe(201);
    // ... and may even come back to the first one later, once she has left the second
    const again = (await post(ann, `/api/v1/games/${b}/leave`)).json().confirmationCode;
    await post(ann, `/api/v1/games/${b}/leave/confirm`, { confirmationCode: again });
    expect((await post(ann, `/api/v1/games/${a}/players`, { piece: 'dog' })).statusCode).toBe(201);
  });
});

describe('leaving a game in progress', () => {
  async function started() {
    const ctx = setup();
    const id = (await newGame(ctx.app, { rollOffForFirstTurn: false })).state.id as string;
    const ann = await joinAs(ctx.app, id, 'Ann', 'dog');
    const bob = await joinAs(ctx.app, id, 'Bob', 'car');
    const cy = await joinAs(ctx.app, id, 'Cy', 'hat');
    ctx.tick(31); // the 30-second countdown runs out; the next request starts the room
    expect((await viewGame(ctx.app, id, ann)).state.phase).toBe('awaiting_roll');
    // Give Cy something to lose
    const game = (await ctx.repo.get(id))!;
    await ctx.repo.save({
      ...game,
      players: game.players.map((p) => (p.id === cy.playerId ? { ...p, cash: 640 } : p)),
      properties: game.properties.map((p) => (p.spaceIndex === 1 || p.spaceIndex === 3 ? { ...p, ownerId: cy.playerId, buildings: p.spaceIndex === 1 ? 2 : 0 } : p)),
      bank: { houses: 30, hotels: 12 },
    });
    return { ...ctx, id, ann, bob, cy };
  }

  it('warns what is forfeited, then hands everything to the bank and auctions the properties', async () => {
    const { app, post, id, ann, bob, cy } = await started();
    const asked = (await post(cy, `/api/v1/games/${id}/leave`)).json();
    expect(asked).toMatchObject({ inLobby: false, assetsGoTo: null, forfeits: { cash: 640, properties: [1, 3], buildings: 2, getOutOfJailCards: 0 } });
    expect(asked.message).toMatch(/permanent/);
    expect(asked.message).toMatch(/\$640 cash and 2 properties/);
    expect(asked.message).toMatch(/auction/);

    const done = await post(cy, `/api/v1/games/${id}/leave/confirm`, { confirmationCode: asked.confirmationCode });
    expect(done.statusCode).toBe(200);
    const view = done.json();
    expect(view.events.find((e: { type: string }) => e.type === 'player_left')).toMatchObject({ playerId: cy.playerId, creditorId: null, propertiesTransferred: [1, 3] });
    const props = view.state.properties as { spaceIndex: number; ownerId: string | null }[];
    expect(props.filter((p) => p.spaceIndex === 1 || p.spaceIndex === 3).map((p) => p.ownerId)).toEqual([null, null]);
    expect(view.state.players.find((p: { id: string }) => p.id === cy.playerId)).toMatchObject({ cash: 0, bankrupt: true, left: true });
    expect(view.state.bank.houses).toBe(32);
    // Open for purchase: Bob (first to bid) can buy Mediterranean Avenue
    expect(view.state.phase).toBe('auction');
    expect(view.availableActions[bob.playerId]).toContain('auction_bid');
    const bid = await post(bob, `/api/v1/games/${id}/actions/auction/bid`, { amount: 40 });
    expect(bid.statusCode).toBe(200);
    // Cy is free to join another game, and can no longer act in this one
    expect((await app.inject({ url: '/api/v1/me', headers: cy.headers })).json().activeGameId).toBeNull();
    expect((await post(cy, `/api/v1/games/${id}/actions/roll`)).statusCode).toBe(409); // out of the game: nothing is theirs to do
    expect((await post(cy, `/api/v1/games/${id}/leave`)).statusCode).toBe(422); // already out
    void ann;
  });

  it('cannot leave a finished game', async () => {
    const { repo, post, id, ann } = await started();
    await repo.save({ ...(await repo.get(id))!, phase: 'finished' });
    const res = await post(ann, `/api/v1/games/${id}/leave`);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toMatch(/over/);
  });

  it('names the creditor when a debt means they get the assets instead', async () => {
    const { repo, post, id, ann, bob } = await started();
    const game = (await repo.get(id))!;
    await repo.save({
      ...game,
      phase: 'resolving_debt',
      debts: [{ debtorId: ann.playerId, creditorId: bob.playerId, amount: 500, reason: 'rent', payees: null, kind: 'rent', spaceIndex: 39, inherited: null }],
    });
    const asked = (await post(ann, `/api/v1/games/${id}/leave`)).json();
    expect(asked.assetsGoTo).toBe(bob.playerId);
    expect(asked.message).toMatch(/the player you owe/);
  });
});
