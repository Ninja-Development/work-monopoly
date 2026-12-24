import { describe, expect, it } from 'vitest';
import {
  actionTargets,
  applyAction,
  availableActions,
  seededRandom,
  type Action,
  type ActionType,
  type GameState,
  type RandomSource,
} from '../../src/engine/index.js';
import { startedGameN } from '../helpers.js';

const MAX_STEPS = 8000;

type SpaceAction = Extract<Action, { spaceIndex: number }>['type'];

/** Who must act now: the bidder in an auction, the debtor in a debt (not always the turn player), else the turn player. */
function actor(state: GameState): string {
  if (state.phase === 'auction') return state.auction!.currentBidderId;
  if (state.phase === 'resolving_debt') return state.debts[0]!.debtorId;
  return state.players[state.currentPlayerIndex]!.id;
}

function fail(message: string, step: number, state: GameState): never {
  throw new Error(`${message} (step ${step}, phase ${state.phase})`);
}

/** Cheap invariant checks run after every action. */
function checkInvariants(state: GameState, step: number) {
  for (const p of state.players) {
    if (p.cash < 0) fail(`${p.name} has negative cash ${p.cash}`, step, state);
    if (p.bankrupt && p.cash !== 0) fail(`${p.name} is bankrupt but holds cash`, step, state);
  }
  let houses = 0;
  let hotels = 0;
  for (const prop of state.properties) {
    if (prop.ownerId) {
      const owner = state.players.find((p) => p.id === prop.ownerId);
      if (!owner) fail(`space ${prop.spaceIndex} has an unknown owner`, step, state);
      if (owner.bankrupt) fail(`bankrupt player owns space ${prop.spaceIndex}`, step, state);
    } else if (prop.buildings > 0 || prop.mortgaged) {
      fail(`unowned space ${prop.spaceIndex} has buildings or a mortgage`, step, state);
    }
    if (prop.mortgaged && prop.buildings > 0) fail(`mortgaged space ${prop.spaceIndex} has buildings`, step, state);
    if (prop.buildings === 5) hotels++;
    else houses += prop.buildings;
  }
  for (const p of state.players) {
    const held = Object.values(state.decks).filter((d) => d.jailCardHolder === p.id).length;
    if (p.getOutOfJailCards !== held) fail(`${p.name} jail cards (${p.getOutOfJailCards}) disagree with the decks (${held})`, step, state);
  }
  // Building credits (won in a shortage auction, not yet placed) are houses/hotels taken from the bank.
  const creditHouses = state.players.reduce((n, p) => n + p.buildingCredits.houses, 0);
  const creditHotels = state.players.reduce((n, p) => n + p.buildingCredits.hotels, 0);
  if (state.bank.houses + houses + creditHouses !== 32) fail('houses are not conserved', step, state);
  if (state.bank.hotels + hotels + creditHotels !== 12) fail('hotels are not conserved', step, state);
  for (const p of state.players) {
    if (p.bankrupt && (p.buildingCredits.houses > 0 || p.buildingCredits.hotels > 0)) fail(`${p.name} is bankrupt but holds building credits`, step, state);
  }
  if (state.auction && state.auction.kind === 'property') {
    const bidder = state.players.find((p) => p.id === state.auction!.highBidderId);
    if (bidder && bidder.cash < state.auction.highBid) fail('the high bidder cannot cover their bid', step, state);
  }
  if (state.phase === 'resolving_debt' && state.debts.length === 0) fail('resolving_debt with no debts', step, state);
  for (const d of state.debts) {
    if (state.players.find((p) => p.id === d.debtorId)!.bankrupt) fail('a bankrupt player still owes a debt', step, state);
  }
}

/** A simple bot: buys, builds, bids modestly, and raises cash only when in debt. */
function choose(state: GameState, id: string, rng: RandomSource): Action {
  const options = availableActions(state, id);
  const has = (t: ActionType) => options.includes(t);
  const targeted = (type: SpaceAction): Action => {
    const targets = actionTargets(state, id)[type]!;
    return { type, spaceIndex: targets[rng.int(0, targets.length - 1)]! };
  };

  if (state.phase === 'resolving_debt') {
    if (has('pay_debt')) return { type: 'pay_debt' };
    if (has('sell_building')) return targeted('sell_building');
    if (has('mortgage_property')) return targeted('mortgage_property');
    return { type: 'declare_bankruptcy' };
  }
  if (state.phase === 'auction') {
    const cash = state.players.find((p) => p.id === id)!.cash;
    const bid = state.auction!.highBid + rng.int(1, 80);
    return has('auction_bid') && bid <= cash && rng.int(1, 4) > 1 ? { type: 'auction_bid', amount: bid } : { type: 'auction_pass' };
  }
  if (has('buy_property') && rng.int(1, 5) > 1) return { type: 'buy_property' };
  if (has('decline_property')) return { type: 'decline_property' };
  if (has('build') && rng.int(1, 10) > 3) return targeted('build');
  if (has('pay_jail_fine') && rng.int(1, 3) === 1) return { type: 'pay_jail_fine' };
  if (has('roll_dice')) return { type: 'roll_dice' };
  if (has('end_turn')) return { type: 'end_turn' };
  return fail(`no sensible action among ${options.join(', ')}`, 0, state);
}

/**
 * Occasionally has players trade: a recipient answers a pending proposal, or the player whose turn
 * it is offers one of their properties for cash. Returns the action to take, or null.
 */
function tradeMove(state: GameState, rng: RandomSource): { id: string; action: Action } | null {
  if (state.phase === 'lobby' || state.phase === 'finished') return null;
  if (state.trades.length > 0 && rng.int(1, 4) === 1) {
    const trade = state.trades[rng.int(0, state.trades.length - 1)]!;
    return { id: trade.toId, action: { type: rng.int(1, 2) === 1 ? 'accept_trade' : 'reject_trade', tradeId: trade.id } };
  }
  if (rng.int(1, 12) !== 1) return null;
  // Anyone may propose at any time, not just the turn player.
  const live = state.players.filter((p) => !p.bankrupt);
  const me = live[rng.int(0, live.length - 1)]!;
  const mine = state.properties.filter((p) => p.ownerId === me.id);
  const others = state.players.filter((p) => p.id !== me.id && !p.bankrupt);
  if (mine.length === 0 || others.length === 0) return null;
  const to = others[rng.int(0, others.length - 1)]!;
  const cash = rng.int(1, Math.max(1, Math.min(400, to.cash)));
  return {
    id: me.id,
    action: {
      type: 'propose_trade',
      toPlayerId: to.id,
      give: { cash: 0, properties: [mine[rng.int(0, mine.length - 1)]!.spaceIndex], jailCards: [] },
      receive: { cash, properties: [], jailCards: [] },
    },
  };
}

/** Any non-bankrupt player occasionally mortgages, unmortgages, builds or sells, whoever's turn it is. */
function managementMove(state: GameState, rng: RandomSource): { id: string; action: Action } | null {
  if (state.phase === 'lobby' || state.phase === 'finished' || rng.int(1, 6) !== 1) return null;
  const live = state.players.filter((p) => !p.bankrupt);
  const me = live[rng.int(0, live.length - 1)]!;
  const targets = actionTargets(state, me.id);
  const types = (['mortgage_property', 'unmortgage_property', 'build', 'sell_building'] as const).filter((t) => (targets[t]?.length ?? 0) > 0);
  if (types.length === 0) return null;
  const type = types[rng.int(0, types.length - 1)]!;
  const list = targets[type]!;
  return { id: me.id, action: { type, spaceIndex: list[rng.int(0, list.length - 1)]! } };
}

/** Now and then a player quits, from whatever the game is doing: mid-auction, in debt, mid-turn. */
function leaveMove(state: GameState, rng: RandomSource): { id: string; action: Action } | null {
  if (state.phase === 'lobby' || state.phase === 'finished' || rng.int(1, 250) !== 1) return null;
  const live = state.players.filter((p) => !p.bankrupt);
  return { id: live[rng.int(0, live.length - 1)]!.id, action: { type: 'leave_game' } };
}

/** Plays random-but-legal moves until the game finishes or the step cap is reached. */
function simulate(seed: number, players: number, maxSteps = MAX_STEPS) {
  const rng = seededRandom(seed);
  let { state } = startedGameN(players, {}, rng); // shuffles the card decks too
  let step = 0;
  let tradesAccepted = 0;
  let leaves = 0;
  for (; step < maxSteps && state.phase !== 'finished'; step++) {
    // Trades may be refused (a property in a built-up colour group, or cash that has since gone); that is fine.
    const trade = tradeMove(state, rng) ?? managementMove(state, rng) ?? leaveMove(state, rng);
    if (trade) {
      try {
        const result = applyAction(state, trade.id, trade.action, rng);
        state = result.state;
        if (result.events.some((e) => e.type === 'trade_accepted')) tradesAccepted++;
        if (result.events.some((e) => e.type === 'player_left')) leaves++;
        checkInvariants(state, step);
      } catch (e) {
        if ((e as Error).name !== 'EngineError') throw e;
      }
      continue;
    }
    const id = actor(state);
    if (availableActions(state, id).length === 0) fail('nobody can act: the game is stuck', step, state);
    state = applyAction(state, id, choose(state, id, rng), rng).state;
    checkInvariants(state, step);
  }
  return { state, step, tradesAccepted, leaves };
}

describe('simulated games', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('seed %i: random legal play never reaches an invalid state', { timeout: 30_000 }, (seed) => {
    const { state } = simulate(seed, 2 + (seed % 3));
    if (state.phase === 'finished') {
      const alive = state.players.filter((p) => !p.bankrupt);
      expect(alive).toHaveLength(1);
      expect(state.winnerId).toBe(alive[0]!.id);
    }
  });

  it('players complete trades during games', { timeout: 30_000 }, () => {
    const accepted = [21, 22, 23, 24].reduce((sum, seed) => sum + simulate(seed, 3, 1500).tradesAccepted, 0);
    expect(accepted).toBeGreaterThan(0);
  });

  it('players leave mid-game without ever breaking an invariant', { timeout: 60_000 }, () => {
    const seeds = Array.from({ length: 30 }, (_, i) => 300 + i);
    const results = seeds.map((seed) => simulate(seed, 3 + (seed % 3), 3000));
    expect(results.reduce((n, r) => n + r.leaves, 0)).toBeGreaterThan(10);
    for (const { state } of results) {
      if (state.phase === 'finished') expect(state.players.filter((p) => !p.bankrupt)).toHaveLength(1);
    }
  });

  it('games play through to a winner', () => {
    // Deterministic seeds. Some games stall with everyone rich (there are no cards yet), so we only
    // require that several reach a winner quickly.
    const results = [11, 12, 13, 14, 15, 16].map((seed) => simulate(seed, 3, 3000).state.phase);
    expect(results.filter((p) => p === 'finished').length).toBeGreaterThanOrEqual(2);
  }, 30_000);
});
