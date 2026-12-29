import { describe, expect, it } from 'vitest';
import { BUILD_ABOVE, decide, unmortgageCost } from '../src/decide.js';
import { RESERVE } from '../src/bidding.js';
import type { ActionType, GameState, GameView, Player } from '../src/types.js';

const ME = 'me';
const ANN = 'ann';
const player = (id: string, cash: number): Player => ({ id, name: id, cash, position: 0, inJail: false, getOutOfJailCards: 0, bankrupt: false, left: false });
const ownable = [1, 3, 5, 6, 8, 9, 11, 12, 13, 14, 15, 16, 18, 19, 21, 23, 24, 25, 26, 27, 28, 29, 31, 32, 34, 35, 37, 39];

/** At the end of my turn, with `cash`, owning `owned`, of which `mortgaged` are mortgaged and `unmortgageable` are offered by the engine. */
function turnEnd(cash: number, owned: number[], mortgaged: number[], unmortgageable: number[], extra: ActionType[] = []): GameView {
  const state: GameState = {
    id: 'g', phase: 'awaiting_end_turn', players: [player(ME, cash), player(ANN, 1500)], currentPlayerIndex: 0, auction: null, debts: [], trades: [], winnerId: null, placements: [], eventSeq: 1,
    properties: ownable.map((i) => ({ spaceIndex: i, ownerId: owned.includes(i) ? ME : null, mortgaged: mortgaged.includes(i), buildings: 0 })),
  };
  return { state, availableActions: { [ME]: ['end_turn', 'unmortgage_property', ...extra] }, actionTargets: { [ME]: { unmortgage_property: unmortgageable } } };
}

describe('lifting mortgages', () => {
  it('costs the mortgage value plus 10%, rounded up to a whole dollar', () => {
    expect(unmortgageCost(1)).toBe(33); // Mediterranean, $60: 30 + 3
    expect(unmortgageCost(39)).toBe(220); // Boardwalk, $400: 200 + 20
    expect(unmortgageCost(12)).toBe(83); // a utility, $150: 75 + 7.5 rounds up to 83, as the engine does
  });

  it('lifts a mortgage at the end of its turn when it has cash to spare', () => {
    expect(decide(turnEnd(1000, [1], [1], [1]), ME)).toEqual({ type: 'unmortgage', spaceIndex: 1 });
  });

  it('keeps its reserve: it lifts one only if it would still have the reserve left', () => {
    expect(decide(turnEnd(unmortgageCost(1) + RESERVE, [1], [1], [1]), ME)).toEqual({ type: 'unmortgage', spaceIndex: 1 });
    expect(decide(turnEnd(unmortgageCost(1) + RESERVE - 1, [1], [1], [1]), ME)).toEqual({ type: 'end_turn' });
  });

  it('starts with a property in a colour group it owns outright, since that is what lets it build', () => {
    // It owns the whole brown group (1, 3) and one light blue (6). Space 6 is listed first, but brown comes first.
    expect(decide(turnEnd(1000, [1, 3, 6], [1, 3, 6], [6, 1, 3]), ME)).toEqual({ type: 'unmortgage', spaceIndex: 1 });
  });

  it('takes the first space the engine offers when none completes a group', () => {
    expect(decide(turnEnd(1000, [6, 11], [6, 11], [11, 6]), ME)).toEqual({ type: 'unmortgage', spaceIndex: 11 });
  });

  it('does it before building, and builds once nothing is mortgaged', () => {
    const building = turnEnd(BUILD_ABOVE + 1000, [1, 3], [], [], ['build']);
    expect(decide({ ...building, actionTargets: { [ME]: { build: [1] } } }, ME)).toEqual({ type: 'build', spaceIndex: 1 });
    const mortgaged = turnEnd(BUILD_ABOVE + 1000, [1, 3], [1], [1], ['build']);
    expect(decide({ ...mortgaged, actionTargets: { [ME]: { build: [3], unmortgage_property: [1] } } }, ME)).toEqual({ type: 'unmortgage', spaceIndex: 1 });
  });

  it('does nothing when the engine offers nothing to lift', () => {
    expect(decide(turnEnd(5000, [1], [], []), ME)).toEqual({ type: 'end_turn' });
  });
});

describe('where it builds', () => {
  /** Owns the whole of each group in `owned`, with `houses` on each listed space, and the engine allows building on `targets`. */
  function builder(owned: number[], houses: Record<number, number>, targets: number[]): GameView {
    const v = turnEnd(2000, owned, [], [], ['build']);
    const state = { ...v.state, properties: v.state.properties.map((p) => ({ ...p, buildings: houses[p.spaceIndex] ?? 0 })) };
    return { state, availableActions: v.availableActions, actionTargets: { [ME]: { build: targets } } };
  }

  it('builds on the dearer group when nothing is built yet', () => {
    // Brown (1, 3) at $60 and dark blue (37, 39) at $350-400: it starts with the dark blue, on Boardwalk.
    expect(decide(builder([1, 3, 37, 39], {}, [1, 3, 37, 39]), ME)).toEqual({ type: 'build', spaceIndex: 39 });
  });

  it('finishes the group it has started before starting another', () => {
    // One house already on brown, so brown comes first even though dark blue is dearer.
    expect(decide(builder([1, 3, 37, 39], { 1: 1 }, [3, 37, 39]), ME)).toEqual({ type: 'build', spaceIndex: 3 });
  });

  it('takes the dearer street within a group, and the lower index when they cost the same', () => {
    expect(decide(builder([6, 8, 9], {}, [9, 6, 8]), ME)).toEqual({ type: 'build', spaceIndex: 9 }); // Connecticut ($120) beats Oriental and Vermont ($100)
    expect(decide(builder([1, 3], {}, [3, 1]), ME)).toEqual({ type: 'build', spaceIndex: 1 }); // same price: lowest index
  });
});

