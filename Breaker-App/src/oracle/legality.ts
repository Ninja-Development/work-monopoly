// What a player may do in a given state, worked out from the rules alone.
import { groupOf, liftCost, propertyAt } from './rulebook.js';
import type { State } from './view.js';

export const MANAGEMENT = ['mortgage_property', 'unmortgage_property', 'build', 'sell_building'] as const;
export type Management = (typeof MANAGEMENT)[number];

const prop = (s: State, i: number) => s.properties.find((p) => p.spaceIndex === i);
const spendable = (s: State, id: string) => {
  const cash = s.players.find((p) => p.id === id)!.cash;
  return s.phase === 'auction' && s.auction?.highBidderId === id ? cash - s.auction.highBid : cash;
};

/** Whether the action on this space is legal now. A build that starts a shortage auction counts as legal. */
export function mayManage(s: State, id: string, action: Management, index: number): boolean {
  const player = s.players.find((p) => p.id === id);
  if (s.phase === 'lobby' || s.phase === 'finished' || !player || player.bankrupt) return false;
  const space = propertyAt(index);
  const mine = prop(s, index);
  if (!space || !mine || mine.ownerId !== id) return false;
  const group = groupOf(space).map((g) => prop(s, g.index)!);
  const inDebt = s.debts.some((d) => d.debtorId === id);
  switch (action) {
    case 'mortgage_property':
      return !mine.mortgaged && group.every((g) => space.kind !== 'street' || g.buildings === 0);
    case 'unmortgage_property':
      return mine.mortgaged && !inDebt && spendable(s, id) >= liftCost(space);
    case 'sell_building':
      return space.kind === 'street' && mine.buildings > 0 && mine.buildings === Math.max(...group.map((g) => g.buildings));
    case 'build': {
      if (space.kind !== 'street' || inDebt || s.phase === 'auction') return false;
      if (group.some((g) => g.ownerId !== id || g.mortgaged)) return false;
      if (mine.buildings >= 5 || mine.buildings !== Math.min(...group.map((g) => g.buildings))) return false;
      const kind = mine.buildings === 4 ? 'hotels' : 'houses';
      return player.buildingCredits[kind] > 0 || (s.bank[kind] > 0 && spendable(s, id) >= space.houseCost);
    }
  }
}

/** The actions tied to the phase that this player should be offered (management and trading aside). */
export function expectedMainActions(s: State, id: string): string[] {
  const p = s.players.find((x) => x.id === id);
  if (!p || p.bankrupt || s.phase === 'lobby' || s.phase === 'finished') return [];
  const myTurn = s.players[s.currentPlayerIndex]?.id === id;
  switch (s.phase) {
    case 'auction':
      return s.auction?.currentBidderId !== id ? [] : p.cash > s.auction.highBid ? ['auction_bid', 'auction_pass'] : ['auction_pass'];
    case 'resolving_debt': {
      const debt = s.debts.find((d) => d.debtorId === id);
      return !debt ? [] : p.cash >= debt.amount ? ['pay_debt', 'declare_bankruptcy'] : ['declare_bankruptcy'];
    }
    case 'awaiting_roll':
      return !myTurn ? [] : ['roll_dice', ...(p.inJail && p.cash >= 50 ? ['pay_jail_fine'] : []), ...(p.inJail && p.getOutOfJailCards > 0 ? ['use_jail_card'] : [])];
    case 'awaiting_buy_decision':
      return !myTurn ? [] : [...(p.cash >= (propertyAt(p.position)?.price ?? Infinity) ? ['buy_property'] : []), 'decline_property'];
    case 'awaiting_end_turn':
      return myTurn ? ['end_turn'] : [];
  }
}
