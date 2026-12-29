import { describe, expect, it } from 'vitest';
import { BUILD_ABOVE, decide } from '../src/decide.js';
import type { ActionType, GamePhase, GameView, Player, TargetAction, Trade } from '../src/types.js';

const ME = 'me';
const THEM = 'them';

const player = (id: string): Player => ({ id, name: id, cash: 1500, position: 0, inJail: false, getOutOfJailCards: 0, bankrupt: false, left: false });

/** A view where the engine says `me` may take `actions` (and `targets`), in `phase`. */
function view(phase: GamePhase, actions: ActionType[], targets: Partial<Record<TargetAction, number[]>> = {}, trades: Trade[] = []): GameView {
  return {
    state: { id: 'g', phase, players: [player(ME), player(THEM)], currentPlayerIndex: 0, properties: [], auction: null, debts: [], trades, winnerId: null, placements: [], eventSeq: 1 },
    availableActions: { [ME]: actions, [THEM]: [] },
    actionTargets: { [ME]: targets, [THEM]: {} },
  };
}

describe('the bot picks only what the engine offers', () => {
  it('does nothing in the lobby, once the game is over, or when it has no actions', () => {
    expect(decide(view('lobby', ['leave_game']), ME)).toBeNull();
    expect(decide(view('finished', []), ME)).toBeNull();
    expect(decide(view('awaiting_roll', ['leave_game']), THEM)).toBeNull(); // not its turn: nothing offered
    expect(decide(view('awaiting_roll', []), ME)).toBeNull();
  });

  it('rolls, and ends its turn', () => {
    expect(decide(view('awaiting_roll', ['roll_dice', 'leave_game']), ME)).toEqual({ type: 'roll' });
    expect(decide(view('awaiting_end_turn', ['end_turn', 'leave_game']), ME)).toEqual({ type: 'end_turn' });
  });

  it('uses a Get Out of Jail Free card before rolling, but never pays the fine', () => {
    expect(decide(view('awaiting_roll', ['roll_dice', 'pay_jail_fine', 'use_jail_card']), ME)).toEqual({ type: 'use_jail_card' });
    expect(decide(view('awaiting_roll', ['roll_dice', 'pay_jail_fine']), ME)).toEqual({ type: 'roll' });
  });

  it('buys the property it landed on when it can, and declines when it cannot', () => {
    expect(decide(view('awaiting_buy_decision', ['buy_property', 'decline_property']), ME)).toEqual({ type: 'buy' });
    expect(decide(view('awaiting_buy_decision', ['decline_property']), ME)).toEqual({ type: 'decline' });
  });

  it('does nothing in an auction when it is not its turn to bid, and passes when it has no interest in the property', () => {
    expect(decide(view('auction', []), ME)).toBeNull(); // somebody else is bidding
    // No auction details at all, so nothing is worth bidding for.
    expect(decide(view('auction', ['auction_bid', 'auction_pass']), ME)).toEqual({ type: 'pass_auction' });
  });

  describe('in debt', () => {
    it('pays as soon as it can', () => {
      expect(decide(view('resolving_debt', ['pay_debt', 'declare_bankruptcy'], { mortgage_property: [1] }), ME)).toEqual({ type: 'pay_debt' });
    });
    it('sells a building before mortgaging', () => {
      expect(decide(view('resolving_debt', ['declare_bankruptcy'], { sell_building: [6], mortgage_property: [1] }), ME)).toEqual({ type: 'sell_building', spaceIndex: 6 });
    });
    it('mortgages when there is nothing to sell', () => {
      expect(decide(view('resolving_debt', ['declare_bankruptcy'], { mortgage_property: [3, 5] }), ME)).toEqual({ type: 'mortgage', spaceIndex: 3 });
    });
    it('declares bankruptcy only when it has nothing left to raise money with', () => {
      expect(decide(view('resolving_debt', ['declare_bankruptcy']), ME)).toEqual({ type: 'declare_bankruptcy' });
    });
    it('waits when the debt is someone else\'s', () => {
      expect(decide(view('resolving_debt', []), ME)).toBeNull();
    });
  });

  describe('trade offers', () => {
    const offer: Trade = { id: 't7', fromId: THEM, toId: ME, give: { cash: 0, properties: [], jailCards: [] }, receive: { cash: 0, properties: [], jailCards: [] } }; // an empty offer: nothing to gain
    it('rejects an offer that gives it nothing, when it has nothing else to do', () => {
      expect(decide(view('awaiting_roll', ['reject_trade', 'accept_trade'], {}, [offer]), ME)).toEqual({ type: 'reject_trade', tradeId: 't7' });
    });
    it('answers an offer made to it before playing its turn, and ignores offers between other players', () => {
      expect(decide(view('awaiting_roll', ['roll_dice', 'reject_trade'], {}, [offer]), ME)).toEqual({ type: 'reject_trade', tradeId: 't7' });
      expect(decide(view('awaiting_roll', ['roll_dice', 'reject_trade'], {}, [{ ...offer, id: 't8', toId: 'third' }]), ME)).toEqual({ type: 'roll' });
    });
  });

  describe('building', () => {
    const withCash = (cash: number, targets: Partial<Record<TargetAction, number[]>>) => {
      const v = view('awaiting_end_turn', ['end_turn', 'build'], targets);
      return { ...v, state: { ...v.state, players: v.state.players.map((p) => (p.id === ME ? { ...p, cash } : p)) } };
    };
    it('builds on a space the engine allows (the dearer street, here Connecticut), before ending its turn, when it has cash to spare', () => {
      expect(decide(withCash(BUILD_ABOVE + 1, { build: [8, 9] }), ME)).toEqual({ type: 'build', spaceIndex: 9 });
    });
    it('keeps a cash reserve: no building at or below the threshold', () => {
      expect(decide(withCash(BUILD_ABOVE, { build: [8] }), ME)).toEqual({ type: 'end_turn' });
    });
    it('ends its turn when the engine allows no building', () => {
      expect(decide(withCash(5000, {}), ME)).toEqual({ type: 'end_turn' });
    });
    it('does not build in the middle of a roll, or on someone else\'s turn', () => {
      expect(decide(view('awaiting_roll', ['roll_dice', 'build'], { build: [8] }), ME)).toEqual({ type: 'roll' });
      expect(decide(view('awaiting_end_turn', ['build'], { build: [8] }), THEM)).toBeNull();
    });
  });

  it('never picks trading proposals, unmortgaging or leaving, however many of them the engine offers', () => {
    const everything: ActionType[] = ['unmortgage_property', 'propose_trade', 'leave_game', 'cancel_trade'];
    expect(decide(view('awaiting_roll', ['roll_dice', ...everything]), ME)).toEqual({ type: 'roll' });
    expect(decide(view('awaiting_end_turn', ['end_turn', ...everything]), ME)).toEqual({ type: 'end_turn' });
  });
});
