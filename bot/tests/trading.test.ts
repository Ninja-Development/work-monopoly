import { describe, expect, it } from 'vitest';
import { decide } from '../src/decide.js';
import { ASK, answerTrade, askingPrice, findOffer, OFFER_PERCENT, promisedCash, worthToBuyer } from '../src/trading.js';
import { RESERVE } from '../src/bidding.js';
import type { GamePhase, GameState, GameView, Player, Trade, TradeAssets } from '../src/types.js';

const ME = 'me';
const ANN = 'ann';
const BOB = 'bob';

const player = (id: string, cash = 1500, extra: Partial<Player> = {}): Player => ({ id, name: id, cash, position: 0, inJail: false, getOutOfJailCards: 0, bankrupt: false, left: false, ...extra });
const ownable = [1, 3, 5, 6, 8, 9, 11, 12, 13, 14, 15, 16, 18, 19, 21, 23, 24, 25, 26, 27, 28, 29, 31, 32, 34, 35, 37, 39];

interface Setup {
  cash?: Record<string, number>;
  players?: Player[];
  mortgaged?: number[];
  built?: number[];
  trades?: Trade[];
  phase?: GamePhase;
}

/** A game where `owned` says who owns which spaces ({ me: [1], ann: [3] }); the rest belong to the bank. */
function game(owned: Record<string, number[]>, { cash = {}, players, mortgaged = [], built = [], trades = [], phase = 'awaiting_end_turn' }: Setup = {}): GameState {
  const ownerOf = (i: number) => Object.entries(owned).find(([, spaces]) => spaces.includes(i))?.[0] ?? null;
  return {
    id: 'g', phase, currentPlayerIndex: 0, auction: null, debts: [], trades, winnerId: null, placements: [], eventSeq: 1,
    players: players ?? [player(ME, cash[ME] ?? 1500), player(ANN, cash[ANN] ?? 1500), player(BOB, cash[BOB] ?? 1500)],
    properties: ownable.map((i) => ({ spaceIndex: i, ownerId: ownerOf(i), mortgaged: mortgaged.includes(i), buildings: built.includes(i) ? 1 : 0 })),
  };
}

const assets = (extra: Partial<TradeAssets> = {}): TradeAssets => ({ cash: 0, properties: [], jailCards: [], ...extra });
/** An offer from `from` to ME: they hand over `give` and ask for `receive`. */
const offer = (from: string, give: Partial<TradeAssets>, receive: Partial<TradeAssets>): Trade => ({ id: 't1', fromId: from, toId: ME, give: assets(give), receive: assets(receive) });

describe('prices', () => {
  it('asks the list price for an ordinary sale', () => {
    expect(askingPrice(game({ [ANN]: [3] }), ANN, 3, ME)).toBe(60); // Baltic, and Mediterranean (1) is with the bank
  });

  it('asks 1.5 times when the sale hands the buyer a full set', () => {
    expect(ASK.buyerCompletes).toBe(150);
    expect(askingPrice(game({ [ANN]: [3], [ME]: [1] }), ANN, 3, ME)).toBe(90);
  });

  it('asks double when selling weakens a set the seller is building', () => {
    expect(askingPrice(game({ [ANN]: [6, 8] }), ANN, 6, ME)).toBe(200);
  });

  it('will not sell the last space of its own set at any price', () => {
    expect(askingPrice(game({ [ANN]: [1, 3] }), ANN, 3, ME)).toBe(Infinity);
    expect(askingPrice(game({ [ANN]: [6, 8, 9] }), ANN, 9, ME)).toBe(Infinity);
  });

  it('values a property by how it fits what the buyer owns', () => {
    expect(worthToBuyer(game({ [ME]: [1] }), ME, 3)).toBe(150); // finishes the brown set: 60 x 250%
    expect(worthToBuyer(game({ [ME]: [6] }), ME, 9)).toBe(192); // 120 x 160%
    expect(worthToBuyer(game({}), ME, 39)).toBe(300); // 400 x 75%
  });
});

describe('proposing a trade', () => {
  it('buys the missing space to finish a set, offering a little over the seller\'s asking price', () => {
    const state = game({ [ME]: [1], [ANN]: [3] });
    expect(OFFER_PERCENT).toBe(110);
    expect(findOffer(state, ME)).toEqual({ toPlayerId: ANN, give: assets({ cash: 99 }), receive: assets({ properties: [3] }) });
  });

  it('is happy to move closer to a set it has only started', () => {
    // Light blue is 6, 8, 9. I hold Oriental; Ann holds Vermont. Buying it takes me to two of three.
    const state = game({ [ME]: [6], [ANN]: [8] });
    expect(findOffer(state, ME)).toEqual({ toPlayerId: ANN, give: assets({ cash: 110 }), receive: assets({ properties: [8] }) });
  });

  it('prefers finishing a set to merely getting closer, then the group it is furthest along in', () => {
    const state = game({ [ME]: [1, 6], [ANN]: [3, 8] }); // brown needs Baltic (completes); light blue is 1 of 3
    expect(findOffer(state, ME)?.receive.properties).toEqual([3]);
    const progress = game({ [ME]: [6, 11], [ANN]: [8, 13], [BOB]: [3] }); // light blue: 1 of 3, pink: 1 of 3, nothing completes
    expect(findOffer(progress, ME)).not.toBeNull();
  });

  it('does nothing when it owns nothing in a group, or all of it', () => {
    expect(findOffer(game({ [ANN]: [3, 1] }), ME)).toBeNull(); // not my group
    expect(findOffer(game({ [ME]: [1, 3] }), ME)).toBeNull(); // already complete
    expect(findOffer(game({}), ME)).toBeNull();
  });

  it('cannot buy from the bank, from a bankrupt player, or what is mortgaged', () => {
    expect(findOffer(game({ [ME]: [1] }), ME)).toBeNull(); // Baltic is with the bank
    expect(findOffer(game({ [ME]: [1], [ANN]: [3] }, { mortgaged: [3] }), ME)).toBeNull();
    const out = [player(ME), player(ANN, 0, { bankrupt: true }), player(BOB)];
    expect(findOffer(game({ [ME]: [1], [ANN]: [3] }, { players: out }), ME)).toBeNull();
  });

  it('leaves a group alone once anyone has built on it, as the engine will not allow the trade', () => {
    expect(findOffer(game({ [ME]: [6], [ANN]: [8, 9] }, { built: [9] }), ME)).toBeNull();
  });

  it('never leaves itself below its cash reserve', () => {
    const state = (cash: number) => game({ [ME]: [1], [ANN]: [3] }, { cash: { [ME]: cash } });
    expect(findOffer(state(99 + RESERVE), ME)).not.toBeNull();
    expect(findOffer(state(99 + RESERVE - 1), ME)).toBeNull();
  });

  it('does not count cash that is already promised in another open offer', () => {
    const open = offer(ME, { cash: 100 }, { properties: [3] });
    const state = game({ [ME]: [1], [ANN]: [3] }, { cash: { [ME]: 99 + RESERVE + 50 }, trades: [{ ...open, fromId: ME, toId: BOB }] });
    expect(promisedCash(state, ME)).toBe(100);
    expect(findOffer(state, ME)).toBeNull();
  });

  it('will not pay what a seller with their own set in progress asks', () => {
    // Ann holds two of the light blues, so she wants double for one: more than the bot will pay for a non-finishing space.
    expect(findOffer(game({ [ME]: [9], [ANN]: [6, 8] }), ME)).toBeNull();
  });

  describe('while another trade is open in the same group', () => {
    // Ann holds Oriental (6), I hold Vermont (8) and Connecticut (9) is Bob's: a deal for either is there to be made.
    const owned = { [ME]: [8], [ANN]: [6], [BOB]: [9] };
    const open = (from: string, to: string, space: number): Trade => ({ id: 'x', fromId: from, toId: to, give: assets({ cash: 100 }), receive: assets({ properties: [space] }) });

    it('proposes when nothing is open', () => {
      expect(findOffer(game(owned), ME)).not.toBeNull();
    });
    it('waits, whoever the open trade is between: crossing offers are how two bots swap streets for ever', () => {
      expect(findOffer(game(owned, { trades: [open(ANN, BOB, 9)] }), ME)).toBeNull();
      expect(findOffer(game(owned, { trades: [open(ANN, ME, 8)] }), ME)).toBeNull();
    });
    it('carries on in other groups', () => {
      const light = { ...owned, [ME]: [8, 1], [BOB]: [9, 3] }; // brown: I hold Mediterranean, Bob holds Baltic
      const offer = findOffer(game(light, { trades: [open(ANN, BOB, 9)] }), ME);
      expect(offer?.receive.properties).toEqual([3]);
    });
  });

  it('never goes after railroads or utilities, which cannot end a game', () => {
    expect(findOffer(game({ [ME]: [5, 15], [ANN]: [25] }), ME)).toBeNull();
    expect(findOffer(game({ [ME]: [12], [ANN]: [28] }), ME)).toBeNull();
  });
});

describe('answering a trade', () => {
  it('accepts a fair offer for a property it does not need', () => {
    // Ann holds Mediterranean and wants Baltic from me. 99 is above the 90 I would ask.
    const state = game({ [ANN]: [1], [ME]: [3] });
    expect(answerTrade(state, ME, offer(ANN, { cash: 99 }, { properties: [3] }))).toBe('accept');
  });

  it('rejects an offer below its asking price', () => {
    const state = game({ [ANN]: [1], [ME]: [3] });
    expect(answerTrade(state, ME, offer(ANN, { cash: 89 }, { properties: [3] }))).toBe('reject');
    expect(answerTrade(state, ME, offer(ANN, { cash: 90 }, { properties: [3] }))).toBe('reject'); // it must come out ahead, not level
  });

  it('will not hand over the last space of its own set', () => {
    const state = game({ [ME]: [1, 3] });
    expect(answerTrade(state, ME, offer(ANN, { cash: 5000 }, { properties: [3] }))).toBe('reject');
  });

  it('accepts a property that finishes its own set for a modest price', () => {
    const state = game({ [ME]: [1], [ANN]: [3] });
    expect(answerTrade(state, ME, offer(ANN, { properties: [3] }, { cash: 100 }))).toBe('accept'); // worth 150 to me
    expect(answerTrade(state, ME, offer(ANN, { properties: [3] }, { cash: 150 }))).toBe('reject');
  });

  it('accepts a gift of cash', () => {
    expect(answerTrade(game({}), ME, offer(ANN, { cash: 50 }, {}))).toBe('accept');
  });

  describe('its cash reserve', () => {
    // Ann sells me Baltic, which finishes my brown set (worth 150 to me), for $100.
    const sale = offer(ANN, { properties: [3] }, { cash: 100 });
    const mine = (cash: number, trades: Trade[] = []) => game({ [ME]: [1], [ANN]: [3] }, { cash: { [ME]: cash }, trades });

    it('is kept: a good deal is refused if paying for it leaves less than the reserve', () => {
      expect(answerTrade(mine(100 + RESERVE), ME, sale)).toBe('accept');
      expect(answerTrade(mine(100 + RESERVE - 1), ME, sale)).toBe('reject');
    });

    it('counts cash it has promised in its own open offers', () => {
      const promised: Trade = { ...offer(ME, { cash: 120 }, { properties: [8] }), id: 't9', toId: BOB };
      expect(answerTrade(mine(100 + RESERVE + 120, [promised, sale]), ME, sale)).toBe('accept');
      expect(answerTrade(mine(100 + RESERVE + 119, [promised, sale]), ME, sale)).toBe('reject');
    });
  });

  it('rejects what it cannot value or the engine would refuse', () => {
    const base = game({ [ANN]: [1], [ME]: [3] });
    expect(answerTrade(base, ME, offer(ANN, { cash: 500, jailCards: ['chance'] }, { properties: [3] }))).toBe('reject'); // jail cards
    expect(answerTrade(base, ME, offer(ANN, { cash: 500 }, { properties: [3], jailCards: ['chance'] }))).toBe('reject');
    expect(answerTrade(game({ [ANN]: [1], [ME]: [3] }, { mortgaged: [3] }), ME, offer(ANN, { cash: 500 }, { properties: [3] }))).toBe('reject'); // mortgaged
    expect(answerTrade(game({ [ANN]: [1], [ME]: [3] }, { built: [1] }), ME, offer(ANN, { cash: 500 }, { properties: [3] }))).toBe('reject'); // built-on group
    expect(answerTrade(game({ [ANN]: [1], [ME]: [3] }, { cash: { [ANN]: 100 } }), ME, offer(ANN, { cash: 500 }, { properties: [3] }))).toBe('reject'); // they cannot pay
    expect(answerTrade(base, ME, offer(ANN, { cash: 500 }, { properties: [6] }))).toBe('reject'); // I do not own space 6
    expect(answerTrade(base, ME, { ...offer(ANN, { cash: 500 }, { properties: [3] }), toId: BOB })).toBe('reject'); // not offered to me
  });

  it('rejects an empty offer', () => {
    expect(answerTrade(game({}), ME, offer(ANN, {}, {}))).toBe('reject');
  });
});

describe('in the policy', () => {
  const view = (state: GameState, actions: GameView['availableActions'][string], targets: GameView['actionTargets'][string] = {}): GameView => ({
    state, availableActions: { [ME]: actions }, actionTargets: { [ME]: targets },
  });

  it('proposes a trade at the end of its turn, before building', () => {
    const state = game({ [ME]: [1], [ANN]: [3] });
    expect(decide(view(state, ['end_turn', 'build', 'propose_trade'], { build: [1] }), ME)).toMatchObject({ type: 'propose_trade', offer: { toPlayerId: ANN } });
  });

  it('proposes, builds and unmortgages only on its own turn, not whenever the phase is awaiting_end_turn', () => {
    const state = game({ [ME]: [1, 3], [ANN]: [6] }, { phase: 'awaiting_end_turn' });
    const wanting = { ...state, currentPlayerIndex: 1 }; // Ann's turn: she can end it, I cannot
    const view: GameView = {
      state: wanting,
      availableActions: { [ME]: ['propose_trade', 'mortgage_property', 'build', 'leave_game'], [ANN]: ['end_turn', 'propose_trade'] },
      actionTargets: { [ME]: { build: [1] }, [ANN]: {} },
    };
    expect(decide(view, ME)).toBeNull();
  });

  it('has one offer open at a time', () => {
    const open = offer(ME, { cash: 99 }, { properties: [3] });
    const state = game({ [ME]: [1], [ANN]: [3] }, { trades: [{ ...open, toId: ANN }] });
    expect(decide(view(state, ['end_turn', 'propose_trade']), ME)).toEqual({ type: 'end_turn' });
  });

  it('accepts a good offer made to it, and answers before it plays its own turn', () => {
    const state = game({ [ANN]: [1], [ME]: [3] }, { phase: 'awaiting_roll', trades: [offer(ANN, { cash: 99 }, { properties: [3] })] });
    expect(decide(view(state, ['roll_dice', 'accept_trade', 'reject_trade']), ME)).toEqual({ type: 'accept_trade', tradeId: 't1' });
  });

  it('rejects a bad offer made to it', () => {
    const state = game({ [ANN]: [1], [ME]: [3] }, { phase: 'awaiting_roll', trades: [offer(ANN, { cash: 10 }, { properties: [3] })] });
    expect(decide(view(state, ['roll_dice', 'accept_trade', 'reject_trade']), ME)).toEqual({ type: 'reject_trade', tradeId: 't1' });
  });

  it('does not buy what it landed on with cash it has promised in an open offer', () => {
    const open = { ...offer(ME, { cash: 300 }, { properties: [3] }), toId: ANN };
    const landed = (cash: number, trades: Trade[]) => {
      const state = game({}, { phase: 'awaiting_buy_decision', cash: { [ME]: cash }, trades });
      return view({ ...state, players: state.players.map((p) => (p.id === ME ? { ...p, position: 39 } : p)) }, ['buy_property', 'decline_property']); // Boardwalk, $400
    };
    expect(decide(landed(699, [open]), ME)).toEqual({ type: 'decline' }); // 699 - 300 promised = 399
    expect(decide(landed(700, [open]), ME)).toEqual({ type: 'buy' });
    expect(decide(landed(400, []), ME)).toEqual({ type: 'buy' }); // nothing promised: the engine's word is enough
  });

  it('does not spend cash it has promised in an open offer on a house', () => {
    const open = { ...offer(ME, { cash: 300 }, { properties: [3] }), toId: ANN };
    const state = game({ [ME]: [6, 8, 9] }, { cash: { [ME]: 700 }, trades: [open] }); // 700 - 300 promised = 400: below the building threshold
    expect(decide(view(state, ['end_turn', 'build'], { build: [6] }), ME)).toEqual({ type: 'end_turn' });
  });
});
