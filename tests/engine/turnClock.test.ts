import { describe, expect, it } from 'vitest';
import { clockSeconds, resetsClock, timeoutAction, turnClockDue, waitingOn } from '../../src/engine/index.js';
import { startedGame } from '../helpers.js';

describe('turn clock rules', () => {
  it('waits on the player to move in the turn phases, and on a debtor in debt', () => {
    const g = startedGame().state;
    const turnPlayer = g.players[g.currentPlayerIndex]!.id;
    expect(waitingOn(g)).toEqual({ playerId: turnPlayer, phase: 'awaiting_roll' });
    for (const phase of ['awaiting_buy_decision', 'awaiting_end_turn'] as const) expect(waitingOn({ ...g, phase })?.phase).toBe(phase);
    const other = g.players.find((p) => p.id !== turnPlayer)!.id;
    const debt = { debtorId: other, creditorId: null, amount: 10, reason: 'x', payees: null, kind: 'other' as const, spaceIndex: null, inherited: null };
    expect(waitingOn({ ...g, phase: 'resolving_debt', debts: [debt] })).toEqual({ playerId: other, phase: 'resolving_debt' });
    expect(waitingOn({ ...g, phase: 'auction' })).toBeNull();
    expect(waitingOn({ ...g, phase: 'finished' })).toBeNull();
    expect(waitingOn({ ...g, phase: 'lobby' })).toBeNull();
  });

  it('takes the harmless move for each phase, never spending the player\'s money', () => {
    expect(timeoutAction('awaiting_roll')).toEqual({ type: 'roll_dice' });
    expect(timeoutAction('awaiting_buy_decision')).toEqual({ type: 'decline_property' });
    expect(timeoutAction('awaiting_end_turn')).toEqual({ type: 'end_turn' });
    expect(timeoutAction('resolving_debt')).toEqual({ type: 'declare_bankruptcy' });
    expect(timeoutAction('auction')).toBeNull();
  });

  it('uses the debt limit in debt and the turn limit otherwise; 0 means none', () => {
    const g = startedGame().state;
    expect(clockSeconds(g, 'awaiting_roll')).toBe(60);
    expect(clockSeconds(g, 'resolving_debt')).toBe(120);
    expect(clockSeconds({ ...g, options: { ...g.options, turnSeconds: 0 } }, 'awaiting_roll')).toBe(0);
  });

  it('is due at its deadline and not before; no clock is never due', () => {
    const g = { ...startedGame().state, turnClock: { playerId: 'a', phase: 'awaiting_roll' as const, endsAt: 100 } };
    expect(turnClockDue(g, 99)).toBe(false);
    expect(turnClockDue(g, 100)).toBe(true);
    expect(turnClockDue({ ...g, turnClock: null }, 1e12)).toBe(false);
  });

  it('only real progress earns a fresh clock, so mortgaging in a loop cannot stall a turn', () => {
    expect(resetsClock('awaiting_roll', 'roll_dice')).toBe(true);
    expect(resetsClock('awaiting_roll', 'pay_jail_fine')).toBe(true);
    expect(resetsClock('awaiting_roll', 'mortgage_property')).toBe(false);
    expect(resetsClock('awaiting_roll', 'unmortgage_property')).toBe(false);
    expect(resetsClock('awaiting_roll', 'build')).toBe(false);
    expect(resetsClock('resolving_debt', 'sell_building')).toBe(true);
    expect(resetsClock('resolving_debt', 'unmortgage_property')).toBe(false);
  });
});
