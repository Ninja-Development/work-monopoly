// Checks what one successful action did: every dollar is explained by an event, and the amounts follow the rules.
import type { Problem, Severity } from '../log.js';
import { GO_TO_JAIL, TAXES, groupOf, liftCost, mortgageValue, propertyAt } from './rulebook.js';
import type { Event, State } from './view.js';

export interface Step { before: State; after: State; events: Event[]; action: string; actorId: string | null }

const n = (v: unknown) => v as number;
const str = (v: unknown) => v as string;

export function checkTransition({ before, after, events, action }: Step): Problem[] {
  const found: Problem[] = [];
  const bad = (key: string, severity: Severity, category: string, title: string, expected: string, actual: string) => found.push({ key, severity, category, title, expected, actual });
  if (events.some((e) => e.type === 'game_restarted')) return found;

  if (after.eventSeq !== before.eventSeq + events.length) bad('seq', 'medium', 'event feed', 'eventSeq does not match the events returned', String(before.eventSeq + events.length), String(after.eventSeq));

  // ---- The ledger ----
  const expected = new Map(before.players.map((p) => [p.id, p.cash]));
  const move = (id: unknown, amount: number) => typeof id === 'string' && expected.has(id) && expected.set(id, expected.get(id)! + amount);
  // These events repeat the cost of a lifted mortgage inside a cash_paid total.
  const liftsInTotal = events.some((e) => e.type === 'cash_paid' && /mortgage/.test(str(e.reason)));
  for (const e of events) {
    switch (e.type) {
      case 'passed_go': case 'free_parking_collected': move(e.playerId, n(e.amount)); break;
      case 'property_bought': move(e.playerId, -n(e.price)); break;
      case 'rent_paid': move(e.fromId, -n(e.amount)); move(e.toId, n(e.amount)); break;
      case 'tax_paid': case 'fine_paid': case 'auction_won': case 'building_auction_won': move(e.playerId, -n(e.amount)); break;
      case 'cash_received': move(e.playerId, n(e.amount)); move(e.fromId, -n(e.amount)); break;
      case 'cash_paid': {
        const to = e.toIds as string[];
        move(e.playerId, -n(e.amount));
        for (const id of to) move(id, n(e.amount) / to.length);
        break;
      }
      case 'property_mortgaged': move(e.playerId, n(e.amount)); break;
      case 'property_unmortgaged': if (!liftsInTotal) move(e.playerId, -n(e.cost)); break;
      case 'building_built': move(e.playerId, -n(e.cost)); break;
      case 'building_sold': move(e.playerId, n(e.refund)); break;
      case 'trade_accepted': {
        const t = e.trade as { fromId: string; toId: string; give: { cash: number }; receive: { cash: number } };
        move(t.fromId, t.receive.cash - t.give.cash);
        move(t.toId, t.give.cash - t.receive.cash);
        break;
      }
      case 'player_bankrupt': case 'player_left': {
        const id = str(e.playerId);
        if (before.phase !== 'lobby') expected.set(id, 0);
        if (e.creditorId) move(e.creditorId, n(e.cashTransferred));
        else if (n(e.cashTransferred) > 0) {
          const payees = before.debts.find((d) => d.debtorId === id)?.payees ?? [];
          for (const payee of payees) move(payee, n(e.cashTransferred) / payees.length);
        }
        break;
      }
    }
  }
  for (const p of after.players) {
    const want = expected.get(p.id);
    if (want !== undefined && want !== p.cash) bad(`ledger:${action}`, 'critical', 'money', `Money changed without matching events (${action})`, `${p.name} has $${want}`, `$${p.cash}; events: ${events.map((e) => e.type).join(', ')}`);
  }

  // ---- Prices, rents and movement ----
  let dice: number | null = before.lastRoll ? before.lastRoll[0] + before.lastRoll[1] : null;
  let card = '';
  let cardDice = 0;
  for (const e of events) {
    const space = typeof e.spaceIndex === 'number' ? propertyAt(e.spaceIndex) : undefined;
    const price = (what: string, want: number, got: unknown) => {
      if (want !== got) bad(`price:${what}`, 'critical', 'rules', `Wrong ${what} amount`, `$${want} (space ${e.spaceIndex})`, `$${got}`);
    };
    switch (e.type) {
      case 'dice_rolled': {
        const [a, b] = e.dice as [number, number];
        dice = a + b;
        if (![a, b].every((d) => Number.isInteger(d) && d >= 1 && d <= 6) || e.isDouble !== (a === b)) bad('dice', 'critical', 'rules', 'Impossible dice', 'two dice, 1 to 6', JSON.stringify(e));
        break;
      }
      case 'card_drawn': card = str(e.cardId); break;
      case 'card_dice_rolled': cardDice = (e.dice as number[])[0]! + (e.dice as number[])[1]!; break;
      case 'passed_go': price('Go salary', 200, e.amount); break;
      case 'property_bought': price('purchase', space!.price, e.price); break;
      case 'property_mortgaged': price('mortgage', mortgageValue(space!), e.amount); break;
      case 'property_unmortgaged': price('unmortgage', liftCost(space!), e.cost); break;
      case 'building_built': if (e.cost !== 0) price('building cost', space!.houseCost, e.cost); break;
      case 'building_sold': {
        const was = before.properties.find((q) => q.spaceIndex === e.spaceIndex)!.buildings;
        price('building refund', (space!.houseCost / 2) * (was - n(e.buildings)), e.refund);
        break;
      }
      case 'tax_paid': price('tax', TAXES[n(e.spaceIndex)] ?? -1, e.amount); break;
      case 'rent_paid': {
        if (e.toId === null || e.toId === undefined) bad('rent-nobody', 'high', 'events', 'rent_paid names nobody as the receiver', 'a player id in toId', JSON.stringify(e));
        // A debt paid later was fixed when it was incurred; only rent paid on landing can be recomputed.
        if (action === 'pay_debt') break;
        const owner = before.properties.find((q) => q.spaceIndex === e.spaceIndex)!.ownerId;
        const owns = (i: number) => before.properties.find((q) => q.spaceIndex === i)!.ownerId === owner;
        const prop = before.properties.find((q) => q.spaceIndex === e.spaceIndex)!;
        const group = groupOf(space!);
        const held = group.filter((g) => owns(g.index)).length;
        let want: number;
        if (space!.kind === 'railroad') want = space!.rents[held - 1]! * (card.startsWith('chance_railroad') ? 2 : 1);
        else if (space!.kind === 'utility') want = card === 'chance_utility' ? 10 * cardDice : (held === 2 ? 10 : 4) * dice!;
        else {
          const unbroken = held === group.length && group.every((g) => !before.properties.find((q) => q.spaceIndex === g.index)!.mortgaged);
          want = prop.buildings > 0 ? space!.rents[prop.buildings]! : space!.rents[0]! * (unbroken ? 2 : 1);
        }
        if (prop.mortgaged) bad('rent-mortgaged', 'critical', 'rules', 'Rent charged on a mortgaged property', 'no rent', JSON.stringify(e));
        price(`${space!.kind} rent`, want, e.amount);
        break;
      }
    }
  }

  if (action === 'roll_dice') found.push(...checkRoll(before, after, events));
  if (action === 'end_turn') {
    const count = before.players.length;
    let next = before.currentPlayerIndex;
    do next = (next + 1) % count;
    while (before.players[next]!.bankrupt);
    if (after.currentPlayerIndex !== next) bad('turn-order', 'critical', 'rules', 'The turn went to the wrong player', `seat ${next}`, `seat ${after.currentPlayerIndex}`);
  }
  if (action === 'accept_trade') {
    const trade = events.find((e) => e.type === 'trade_accepted')?.trade as State['trades'][number] | undefined;
    if (trade) {
      for (const [assets, to] of [[trade.give, trade.toId], [trade.receive, trade.fromId]] as const) {
        for (const i of assets.properties) if (after.properties.find((q) => q.spaceIndex === i)!.ownerId !== to) bad('trade-transfer', 'critical', 'trading', 'A traded property did not change hands', `space ${i} to ${to}`, 'still elsewhere');
      }
    }
  }
  return found;
}

/** Where a roll should leave the roller, and what landing there must cause. */
function checkRoll(before: State, after: State, events: Event[]): Problem[] {
  const found: Problem[] = [];
  const bad = (key: string, title: string, expected: string, actual: string) => found.push({ key: `roll:${key}`, severity: 'critical', category: 'rules', title, expected, actual });
  const rolled = events.find((e) => e.type === 'dice_rolled');
  if (!rolled) return found;
  const id = str(rolled.playerId);
  const me = before.players.find((p) => p.id === id)!;
  const now = after.players.find((p) => p.id === id)!;
  const [a, b] = rolled.dice as [number, number];
  const seen = events.map((e) => e.type).join(', ');
  const moved = events.filter((e) => e.type === 'player_moved' && e.playerId === id);

  if (!me.inJail && a === b && before.consecutiveDoubles === 2) {
    if (!now.inJail) bad('third-double', 'Three doubles did not send the player to jail', 'in jail', seen);
    return found;
  }
  if (me.inJail) {
    if (a !== b && me.jailTurns < 2 && (moved.length > 0 || !now.inJail)) bad('jail-escape', 'A jailed player moved without doubles', 'stays in jail', seen);
    if (a !== b && me.jailTurns < 2) return found;
    if (a !== b && !events.some((e) => e.type === 'fine_paid' || e.type === 'debt_incurred')) bad('jail-fine', 'Left jail on the third turn without paying', '$50 fine', seen);
    if (events.some((e) => e.type === 'debt_incurred') && moved.length === 0) return found;
  }
  const to = (me.position + a + b) % 40;
  if (moved[0]?.from !== me.position || moved[0]?.to !== to) bad('movement', 'A roll moved the player to the wrong space', `${me.position} to ${to}`, JSON.stringify(moved[0]));
  if (me.position + a + b >= 40 !== events.some((e) => e.type === 'passed_go') && !events.some((e) => e.type === 'card_drawn')) bad('go', 'Go salary paid or missed wrongly', `passed Go: ${me.position + a + b >= 40}`, seen);
  if (!me.inJail && a === b && !now.inJail && after.phase === 'awaiting_end_turn') bad('extra-roll', 'Doubles did not earn another roll', 'awaiting_roll', after.phase);
  if (a !== b && after.phase === 'awaiting_roll' && after.players[after.currentPlayerIndex]?.id === id) bad('free-roll', 'Another roll without doubles', 'turn ends', after.phase);

  if (events.some((e) => e.type === 'card_drawn')) return found;
  if (to === GO_TO_JAIL && !now.inJail) bad('go-to-jail', 'Landing on Go To Jail did nothing', 'in jail', seen);
  if (TAXES[to] && !events.some((e) => e.type === 'tax_paid' || e.type === 'debt_incurred')) bad('tax', 'Tax was not collected', `$${TAXES[to]}`, seen);
  const space = propertyAt(to);
  if (space) {
    const prop = before.properties.find((q) => q.spaceIndex === to)!;
    if (!prop.ownerId && after.phase !== 'awaiting_buy_decision' && !events.some((e) => e.type === 'auction_started') && before.options.auctionsEnabled) bad('unowned', 'Landing on unowned property offered no purchase or auction', 'buy decision or auction', after.phase);
    if (prop.ownerId && prop.ownerId !== id && !prop.mortgaged && !events.some((e) => e.type === 'rent_paid' || e.type === 'debt_incurred')) bad('no-rent', 'No rent charged on an owned property', 'rent', seen);
  }
  return found;
}
