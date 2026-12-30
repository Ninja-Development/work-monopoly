import { BOARD } from './boardData';
import type { GameEvent } from './types';

const money = (n: unknown) => `$${Number(n).toLocaleString('en-US')}`;
const spaceName = (i: unknown) => BOARD[Number(i)]?.name ?? `space ${String(i)}`;

/**
 * One line of plain English for an event, for the log. `nameOf` turns a player id into a name. Events that
 * are only bookkeeping (timers, countdowns) return null and are left out of the log.
 */
export function describeEvent(e: GameEvent, nameOf: (id: string) => string): string | null {
  const p = (key = 'playerId') => nameOf(String(e[key]));
  const who = (id: unknown) => (id === null || id === undefined ? 'the bank' : nameOf(String(id)));
  switch (e.type) {
    case 'game_started': return 'The game has begun.';
    case 'turn_order_decided': return `${p('firstPlayerId')} won the roll-off and goes first.`;
    case 'dice_rolled': {
      const [a, b] = e.dice as [number, number];
      return `${p()} rolled ${a} + ${b} = ${a + b}${e.isDouble ? ' (doubles)' : ''}.`;
    }
    case 'player_moved': return `${p()} moved to ${spaceName(e.to)}.`;
    case 'passed_go': return `${p()} collected ${money(e.amount)} for passing Go.`;
    case 'property_bought': return `${p()} bought ${spaceName(e.spaceIndex)} for ${money(e.price)}.`;
    case 'property_declined': return `${p()} passed on ${spaceName(e.spaceIndex)}.`;
    case 'rent_paid': return `${p('fromId')} paid ${money(e.amount)} rent to ${p('toId')} for ${spaceName(e.spaceIndex)}.`;
    case 'tax_paid': return `${p()} paid ${money(e.amount)} ${spaceName(e.spaceIndex)}.`;
    case 'free_parking_collected': return `${p()} took ${money(e.amount)} from Free Parking.`;
    case 'sent_to_jail': {
      const why = { go_to_jail_space: 'landing on Go To Jail', three_doubles: 'rolling three doubles', card: 'a card' }[String(e.reason)] ?? 'a rule';
      return `${p()} went to jail for ${why}.`;
    }
    case 'card_drawn': return `${p()} drew ${e.deck === 'chance' ? 'Chance' : 'Community Chest'}: “${String(e.text)}”`;
    case 'card_dice_rolled': {
      const [a, b] = e.dice as [number, number];
      return `${p()} rolled ${a} + ${b} for a card.`;
    }
    case 'cash_received': return `${p()} received ${money(e.amount)}${e.fromId ? ` from ${who(e.fromId)}` : ''} (${String(e.reason)}).`;
    case 'cash_paid': {
      const to = (e.toIds as string[]).map(who);
      return `${p()} paid ${money(e.amount)}${to.length ? ` to ${to.join(', ')}` : ''} (${String(e.reason)}).`;
    }
    case 'jail_card_received': return `${p()} kept a Get Out of Jail Free card.`;
    case 'jail_card_returned': return `${p()} used a Get Out of Jail Free card.`;
    case 'left_jail': {
      const how = { doubles: 'by rolling doubles', fine: 'by paying the fine', card: 'with a card', forced_fine: 'after a third failed roll, paying the fine' }[String(e.method)] ?? '';
      return `${p()} got out of jail ${how}.`.replace(' .', '.');
    }
    case 'auction_started': return `Auction for ${spaceName(e.spaceIndex)} begins; ${p('firstBidderId')} bids first.`;
    case 'building_auction_started': return `The bank is short of ${String(e.kind)}s: an auction begins.`;
    case 'building_auction_won': return `${p()} won a ${String(e.kind)} at auction for ${money(e.amount)}.`;
    case 'building_auction_unsold': return `Nobody bought the ${String(e.kind)}.`;
    case 'auction_bid': return `${p()} bid ${money(e.amount)}.`;
    case 'auction_passed': return `${p()} passed.`;
    case 'auction_won': return `${p()} won ${spaceName(e.spaceIndex)} at auction for ${money(e.amount)}.`;
    case 'auction_unsold': return `Nobody bought ${spaceName(e.spaceIndex)}; it stays with the bank.`;
    case 'auction_bid_withdrawn': return `${p()} left, so their ${money(e.amount)} bid is withdrawn.`;
    case 'turn_timed_out': return `${p()} ran out of time; the engine played ${String(e.action).replaceAll('_', ' ')} for them.`;
    case 'player_forfeited_for_inactivity': return `${p()} missed too many turns and is out.`;
    case 'player_joined': return `${String(e.name)} joined.`;
    case 'player_left': return `${p()} left the game.`;
    case 'property_mortgaged': return `${p()} mortgaged ${spaceName(e.spaceIndex)} for ${money(e.amount)}.`;
    case 'property_unmortgaged': return `${p()} paid ${money(e.cost)} to lift the mortgage on ${spaceName(e.spaceIndex)}.`;
    case 'building_built': return `${p()} built ${Number(e.buildings) === 5 ? 'a hotel' : 'a house'} on ${spaceName(e.spaceIndex)}.`;
    case 'building_sold': return `${p()} sold a building on ${spaceName(e.spaceIndex)} for ${money(e.refund)}.`;
    case 'fine_paid': return `${p()} paid a ${money(e.amount)} fine.`;
    case 'debt_incurred': return `${p('debtorId')} owes ${who(e.creditorId)} ${money(e.amount)} (${String(e.reason)}).`;
    case 'player_bankrupt': return `${p()} is bankrupt; everything goes to ${who(e.creditorId)}.`;
    case 'game_over': return `Game over: ${p('winnerId')} wins.`;
    case 'trade_proposed': {
      const t = e.trade as { fromId: string; toId: string };
      return `${nameOf(t.fromId)} offered ${nameOf(t.toId)} a trade.`;
    }
    case 'trade_accepted': {
      const t = e.trade as { fromId: string; toId: string };
      return `${nameOf(t.toId)} accepted ${nameOf(t.fromId)}’s trade.`;
    }
    case 'trade_rejected': return `${p('byPlayerId')} rejected a trade.`;
    case 'trade_cancelled': return `A trade ${{ withdrawn: 'was withdrawn', no_longer_valid: 'is no longer valid', expired: 'expired' }[String(e.reason)] ?? 'ended'}.`;
    case 'turn_ended': return null;
    case 'game_restarted': return 'The organiser restarted the game';
    case 'game_aborted': return 'The organiser ended the game';
    // Timers and countdowns drive the clock, not the story.
    case 'auction_turn_started': case 'auction_turn_timed_out': case 'turn_timer_started': case 'countdown_changed': return null;
    default: return e.type.replaceAll('_', ' ');
  }
}

function assets(a: { cash: number; properties: number[]; jailCards: string[] }): string {
  const parts = [...(a.cash > 0 ? [money(a.cash)] : []), ...a.properties.map(spaceName), ...(a.jailCards.length ? [`${a.jailCards.length} jail card${a.jailCards.length > 1 ? 's' : ''}`] : [])];
  return parts.length ? parts.join(' + ') : 'nothing';
}

/** "Ann offers $200 + Boardwalk to Bob for Park Place". */
export function describeTrade(t: { fromId: string; toId: string; give: Parameters<typeof assets>[0]; receive: Parameters<typeof assets>[0] }, nameOf: (id: string) => string): string {
  return `${nameOf(t.fromId)} offers ${assets(t.give)} to ${nameOf(t.toId)} for ${assets(t.receive)}`;
}

/** What the table is waiting on, in a few words. */
export function statusLine(phase: string, currentName: string, debtors: string[]): string {
  switch (phase) {
    case 'lobby': return 'Waiting for the game to start';
    case 'awaiting_roll': return `${currentName} to roll`;
    case 'awaiting_buy_decision': return `${currentName} is deciding whether to buy`;
    case 'awaiting_end_turn': return `${currentName} is finishing their turn`;
    case 'auction': return 'Auction in progress';
    case 'resolving_debt': return `${debtors.join(', ') || currentName} must raise cash`;
    case 'finished': return 'Game over';
    default: return phase;
  }
}
