import { describe, expect, it } from 'vitest';
import { newGame, registerPlayer, world, type Registered } from './helpers.js';

type W = ReturnType<typeof world>;
const NOW = { rollOffForFirstTurn: false, turnSeconds: 0, debtSeconds: 0, auctionTurnSeconds: 0, botDelayMs: 0, sandbox: true } as const;

const view = async (w: W, id: string, who: Registered) => (await w.app.inject({ url: `/api/v1/games/${id}`, headers: who.headers })).json();
const act = (w: W, id: string, who: Registered, path: string, payload: object = {}) => w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/actions/${path}`, headers: who.headers, payload });

/** What a simple person would do next, from the engine's own list of legal actions. */
async function humanMove(w: W, id: string, who: Registered): Promise<boolean> {
  const v = await view(w, id, who);
  const can: string[] = v.availableActions[who.playerId] ?? [];
  const choose = (action: string, path: string) => (can.includes(action) ? act(w, id, who, path) : null);
  const trade = v.state.trades.find((t: { toId: string }) => t.toId === who.playerId);
  if (trade && can.includes('reject_trade')) return (await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/trades/${trade.id}/reject`, headers: who.headers, payload: {} })).statusCode === 200;
  const res = choose('pay_debt', 'pay-debt') ?? choose('roll_dice', 'roll') ?? choose('buy_property', 'buy-property') ?? choose('decline_property', 'decline-property')
    ?? choose('auction_pass', 'auction/pass') ?? choose('end_turn', 'end-turn') ?? choose('declare_bankruptcy', 'declare-bankruptcy');
  if (!res) return false;
  return (await res).statusCode === 200;
}

async function sandboxRoom(w: W, options: object = {}) {
  const id = (await newGame(w.app, { ...NOW, maxPlayers: 2, bots: 1, ...options })).state.id as string;
  const me = await registerPlayer(w.app, 'Dev');
  const joined = await w.join(id, me, 'dog');
  expect(joined.statusCode).toBe(201);
  return { id, me, joined: joined.json() };
}

describe('bots seated in a sandbox room', () => {
  it('sit down when the first person joins, and start a full room at once', async () => {
    const w = world();
    const { joined } = await sandboxRoom(w);
    expect(joined.state.players.map((p: { name: string; bot: boolean }) => [p.name, p.bot])).toEqual([['Dev', false], ['Bot Ada', true]]);
    expect(joined.state.players[1].id).toBe('bot:bot ada');
    expect(joined.state.phase).toBe('awaiting_roll');
    expect(joined.events.map((e: { type: string }) => e.type)).toEqual(['player_joined', 'player_joined', 'game_started']);
  });

  it('are not registered players, and do not hold up the human joining another game later', async () => {
    const w = world();
    const { id, me } = await sandboxRoom(w);
    expect((await w.app.inject({ url: '/api/v1/me', headers: me.headers })).json().activeGameId).toBe(id);
    const admin = (await w.app.inject({ method: 'POST', url: '/api/v1/admin/login', payload: { password: 'monopoly' } })).json();
    const players = (await w.app.inject({ url: '/api/v1/admin/players', headers: { authorization: `Bearer ${admin.token}` } })).json().players;
    expect(players.map((p: { name: string }) => p.name)).not.toContain('Bot Ada');
  });

  it('leave seats free for other people when fewer than every seat is for a bot', async () => {
    const w = world();
    const { joined } = await sandboxRoom(w, { maxPlayers: 4, bots: 2 });
    expect(joined.state.players.map((p: { bot: boolean }) => p.bot)).toEqual([false, true, true]);
    expect(joined.state.phase).toBe('lobby'); // a seat is left, so it waits (the countdown runs)
    expect(joined.state.startsAt).not.toBeNull();
  });

  it('fill every seat but the first person\'s when no number is given', async () => {
    const w = world();
    const id = (await newGame(w.app, { sandbox: true, botDelayMs: 0 })).state.id as string;
    const joined = (await w.join(id, await registerPlayer(w.app, 'Dev'), 'dog')).json();
    expect(joined.state.players.filter((p: { bot: boolean }) => p.bot)).toHaveLength(3);
    expect(joined.state.phase).toBe('awaiting_roll');
  });

  it('take pieces and names a person has not', async () => {
    const w = world();
    const id = (await newGame(w.app, { ...NOW, maxPlayers: 2, bots: 1 })).state.id as string;
    const joined = (await w.join(id, await registerPlayer(w.app, 'Bot Ada'), 'car')).json();
    const bot = joined.state.players.find((p: { bot: boolean }) => p.bot);
    expect(bot.name).toBe('Bot Bo');
    expect(bot.token).not.toBe('car');
  });

  it('are never added to a real game', async () => {
    const w = world();
    const id = (await newGame(w.app, { maxPlayers: 2 })).state.id as string;
    const joined = (await w.join(id, await registerPlayer(w.app, 'Dev'), 'dog')).json();
    expect(joined.state.players.map((p: { bot: boolean }) => p.bot)).toEqual([false]);
    expect(w.liveTimers()).toEqual([]); // and nothing is waiting to move for one
  });
});

describe('bots playing', () => {
  it('take their turn after the person ends theirs, and hand the move back', async () => {
    const w = world();
    const { id, me } = await sandboxRoom(w);
    while ((await view(w, id, me)).availableActions[me.playerId].includes('roll_dice') || (await view(w, id, me)).availableActions[me.playerId].includes('buy_property') || (await view(w, id, me)).availableActions[me.playerId].includes('decline_property')) {
      await humanMove(w, id, me);
    }
    const before = (await view(w, id, me)).state.eventSeq;
    await humanMove(w, id, me); // end the turn
    expect((await view(w, id, me)).state.eventSeq).toBeGreaterThan(before);
    for (let i = 0; i < 40; i++) {
      await w.fireDue();
      if ((await view(w, id, me)).availableActions[me.playerId].includes('roll_dice')) break;
    }
    const v = await view(w, id, me);
    expect(v.availableActions[me.playerId]).toContain('roll_dice');
    const bot = v.state.players.find((p: { bot: boolean }) => p.bot);
    expect(bot.position !== 0 || bot.cash !== 1500).toBe(true); // it really took a turn
  });

  it('wait for their pause: nothing moves until the timer is due', async () => {
    const w = world();
    const { id, me } = await sandboxRoom(w, { botDelayMs: 2000, rollOffForFirstTurn: false });
    while (!(await view(w, id, me)).availableActions[me.playerId].includes('end_turn')) await humanMove(w, id, me);
    await humanMove(w, id, me);
    const seq = (await view(w, id, me)).state.eventSeq;
    await w.fireDue();
    expect((await view(w, id, me)).state.eventSeq).toBe(seq); // 2 s have not passed
    w.advance(2);
    await w.fireDue();
    expect((await view(w, id, me)).state.eventSeq).toBeGreaterThan(seq);
  });

  it('play a whole game against a person, which is scored on the sandbox board only', { timeout: 120_000 }, async () => {
    const w = world();
    const { id, me } = await sandboxRoom(w, { startingCash: 150 });
    let finished = false;
    for (let i = 0; i < 12_000 && !finished; i++) {
      const moved = await humanMove(w, id, me);
      if (!moved) await w.fireDue();
      if (i % 25 === 0) finished = (await view(w, id, me)).state.phase === 'finished';
    }
    const v = await view(w, id, me);
    expect(v.state.phase).toBe('finished');
    expect(v.state.placements.map((p: { playerId: string }) => p.playerId).sort()).toEqual([me.playerId, 'bot:bot ada'].sort());
    const board = async (scope: string) => (await w.app.inject({ url: `/api/v1/leaderboard?scope=${scope}`, headers: me.headers })).json();
    expect((await board('real')).total).toBe(0);
    expect((await board('all')).total).toBe(2);
    expect((await board('sandbox')).entries.map((e: { name: string }) => e.name).sort()).toEqual(['Bot Ada', 'Dev']);
  });
});

describe('a room with nobody left to play against the bots', () => {
  it('is ended when the last person leaves', async () => {
    const w = world();
    const { id, me } = await sandboxRoom(w, { maxPlayers: 3, bots: 2 });
    const ask = await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave`, headers: me.headers });
    await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave/confirm`, headers: me.headers, payload: { confirmationCode: ask.json().confirmationCode } });
    await w.fireDue();
    await w.fireDue();
    const observer = await registerPlayer(w.app);
    const v = await view(w, id, observer);
    expect(v.state.phase).toBe('finished');
    expect(v.state.placements).toEqual([]);
    expect(w.liveTimers()).toEqual([]);
  });
});
