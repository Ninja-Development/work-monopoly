// Things that must be true of every game state, whatever happened to get there.
import type { Problem, Severity } from '../log.js';
import { MANAGEMENT, expectedMainActions, mayManage } from './legality.js';
import { HOTELS, HOUSES, JAIL, groupOf, propertyAt } from './rulebook.js';
import type { View } from './view.js';

export function checkState(view: View): Problem[] {
  const s = view.state;
  const found: Problem[] = [];
  const bad = (key: string, severity: Severity, title: string, expected: string, actual: string) => found.push({ key: `state:${key}`, severity, category: 'invalid state', title, expected, actual });
  const byId = new Map(s.players.map((p) => [p.id, p]));
  const inPlay = s.phase !== 'lobby';

  for (const p of s.players) {
    if (!Number.isSafeInteger(p.cash) || p.cash < 0) bad('cash', 'critical', 'A player has negative or fractional money', 'cash is a whole number, zero or more', `${p.name}: ${p.cash}`);
    if (!Number.isInteger(p.position) || p.position < 0 || p.position > 39) bad('position', 'critical', 'A player is off the board', 'position 0 to 39', `${p.name}: ${p.position}`);
    if (p.inJail && p.position !== JAIL) bad('jail-position', 'high', 'A jailed player is not on the jail space', 'position 10', `${p.name}: ${p.position}`);
    if (p.jailTurns > 2 && s.phase !== 'resolving_debt') bad('jail-turns', 'high', 'A player stayed in jail past three turns', 'at most 2 failed rolls remembered', `${p.name}: ${p.jailTurns}`);
    const held = Object.values(s.decks).filter((d) => d.jailCardHolder === p.id).length;
    if (p.getOutOfJailCards !== held) bad('jail-cards', 'high', 'Get Out of Jail Free cards do not match the decks', `${p.name} holds ${held}`, `player says ${p.getOutOfJailCards}`);
    if (p.bankrupt && (p.cash !== 0 || s.properties.some((q) => q.ownerId === p.id))) bad('bankrupt-assets', 'critical', 'A bankrupt player still has assets', 'no cash or property', `${p.name}: $${p.cash}`);
    if (p.buildingCredits.houses < 0 || p.buildingCredits.hotels < 0) bad('credits', 'critical', 'Negative building credits', 'zero or more', JSON.stringify(p.buildingCredits));
  }

  let houses = s.bank.houses;
  let hotels = s.bank.hotels;
  for (const p of s.players) {
    houses += p.buildingCredits.houses;
    hotels += p.buildingCredits.hotels;
  }
  for (const q of s.properties) {
    const space = propertyAt(q.spaceIndex);
    if (!space) {
      bad('unknown-property', 'critical', 'A property exists on a space that cannot be owned', 'only streets, railroads and utilities', String(q.spaceIndex));
      continue;
    }
    if (q.ownerId !== null && !byId.has(q.ownerId)) bad('ghost-owner', 'critical', 'A property is owned by someone not in the game', 'owner is a player or nobody', q.ownerId);
    if (q.ownerId === null && (q.mortgaged || q.buildings > 0)) bad('unowned-state', 'high', 'An unowned property is mortgaged or built on', 'clean when returned to the bank', JSON.stringify(q));
    if (!Number.isInteger(q.buildings) || q.buildings < 0 || q.buildings > 5) bad('building-range', 'critical', 'Impossible number of buildings', '0 to 5', JSON.stringify(q));
    if (q.buildings === 5) hotels++;
    else houses += q.buildings;
    if (q.buildings > 0) {
      const group = groupOf(space).map((g) => s.properties.find((x) => x.spaceIndex === g.index)!);
      if (space.kind !== 'street') bad('built-non-street', 'critical', 'A railroad or utility has buildings', 'only streets', JSON.stringify(q));
      if (group.some((g) => g.ownerId !== q.ownerId)) bad('built-without-set', 'critical', 'Buildings on a colour set the owner does not fully hold', 'whole set owned', JSON.stringify(group));
      if (group.some((g) => g.mortgaged)) bad('built-mortgaged', 'critical', 'Buildings on a colour set with a mortgaged street', 'no mortgages in a built set', JSON.stringify(group));
      const levels = group.map((g) => g.buildings);
      if (Math.max(...levels) - Math.min(...levels) > 1) bad('uneven', 'high', 'A colour set is built unevenly', 'levels differ by at most 1 (even building)', `levels ${levels.join(',')} with ${s.bank.houses} houses in the bank`);
    }
  }
  if (s.bank.houses < 0 || s.bank.hotels < 0) bad('bank-negative', 'critical', 'The bank has a negative number of buildings', 'zero or more', JSON.stringify(s.bank));
  if (houses !== HOUSES) bad('house-supply', 'critical', 'Houses were created or destroyed', `${HOUSES} between bank, board and credits`, String(houses));
  if (hotels !== HOTELS) bad('hotel-supply', 'critical', 'Hotels were created or destroyed', `${HOTELS} between bank, board and credits`, String(hotels));

  if ((s.phase === 'auction') !== (s.auction !== null)) bad('auction-phase', 'critical', 'Auction and phase disagree', 'an auction exactly while the phase is auction', `${s.phase}, ${JSON.stringify(s.auction)}`);
  if (s.auction) {
    const a = s.auction;
    const bidder = byId.get(a.currentBidderId);
    if (!bidder || bidder.bankrupt || a.passed.includes(a.currentBidderId)) bad('auction-bidder', 'critical', 'The auction waits on someone who cannot bid', 'an active player who has not passed', a.currentBidderId);
    const high = a.highBidderId ? byId.get(a.highBidderId) : undefined;
    if (a.highBidderId && (!high || a.highBid > high.cash)) bad('auction-funds', 'critical', 'The high bidder cannot pay their bid', 'bid covered by cash', `bid ${a.highBid}, cash ${high?.cash}`);
    if (a.kind === 'property' && s.properties.find((q) => q.spaceIndex === a.spaceIndex)?.ownerId) bad('auction-owned', 'critical', 'An owned property is being auctioned', 'only unowned property', String(a.spaceIndex));
  }
  if (s.pendingAuctions.length > 0 && !s.auction && s.phase !== 'finished') bad('queue-forgotten', 'critical', 'Properties waiting to be auctioned were forgotten', 'the next queued auction starts', `phase ${s.phase}, still queued: ${s.pendingAuctions}`);
  if (s.phase === 'resolving_debt' && s.debts.length === 0) bad('debt-empty', 'critical', 'In debt resolution with no debt', 'at least one debt', 'none');
  if (inPlay && s.debts.length > 0 && !['resolving_debt', 'auction', 'finished'].includes(s.phase)) bad('debt-ignored', 'critical', 'Play carried on while money is owed', 'phase resolving_debt', `${s.phase} with ${JSON.stringify(s.debts)}`);
  for (const d of s.debts) if (byId.get(d.debtorId)?.bankrupt || !(d.amount > 0)) bad('debt-bad', 'high', 'A debt is nonsense', 'positive amount owed by an active player', JSON.stringify(d));
  if (s.freeParkingPot < 0 || (!s.options.freeParkingJackpot && s.freeParkingPot !== 0)) bad('pot', 'high', 'Free Parking pot is wrong', 'zero unless the house rule is on', String(s.freeParkingPot));

  const active = s.players.filter((p) => !p.bankrupt);
  if (s.phase === 'finished' && s.winnerId) {
    if (active.length !== 1 || active[0]!.id !== s.winnerId) bad('winner', 'critical', 'The winner is not the last player standing', 'one active player, the winner', JSON.stringify(active.map((p) => p.name)));
    if (s.placements.length > 0 && new Set(s.placements.map((p) => p.playerId)).size !== s.placements.length) bad('placements', 'high', 'A player is placed twice', 'one place each', JSON.stringify(s.placements));
  }
  if (inPlay && s.phase !== 'finished') {
    if (active.length < 2) bad('no-end', 'critical', 'One player left but the game goes on', 'the game finishes', s.phase);
    const current = s.players[s.currentPlayerIndex];
    if (current?.bankrupt && s.phase.startsWith('awaiting')) bad('dead-turn', 'critical', 'It is a bankrupt player’s turn', 'an active player', current.name);
  }

  // What the engine offers must be exactly what the rules allow.
  for (const p of s.players) {
    const offered = view.availableActions[p.id] ?? [];
    const main = offered.filter((a) => !/^(mortgage_property|unmortgage_property|build|sell_building|leave_game)$|_trade$/.test(a));
    const expected = expectedMainActions(s, p.id);
    // Inherited mortgages change what a debt costs, so the amount alone does not settle it.
    const inherited = s.debts.some((d) => d.debtorId === p.id && d.kind === 'inherited_mortgages');
    if (!inherited && [...main].sort().join() !== [...expected].sort().join()) bad(`offer:${s.phase}:${expected.join('+')}>${main.join('+')}`, 'high', `availableActions is wrong in ${s.phase}`, `[${expected}]`, `[${main}]`);
    for (const action of MANAGEMENT) {
      const listed = view.actionTargets[p.id]?.[action] ?? [];
      const legal = s.properties.map((q) => q.spaceIndex).filter((i) => mayManage(s, p.id, action, i));
      const extra = listed.filter((i) => !legal.includes(i));
      const missing = legal.filter((i) => !listed.includes(i));
      if (extra.length > 0) bad(`targets-extra:${action}`, 'high', `Illegal ${action} offered as a target`, `not offered`, `spaces ${extra} for ${p.name} in ${s.phase}`);
      if (missing.length > 0) bad(`targets-missing:${action}`, 'medium', `Legal ${action} not offered as a target`, `offered`, `spaces ${missing} for ${p.name} in ${s.phase}`);
    }
  }
  return found;
}
