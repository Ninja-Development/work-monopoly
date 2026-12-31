// How the bot values holdings and trades. The aim is complete colour sets, since only those can be built on:
// it will even hand a rival their last card when the set it gets in return is worth about as much.
import { BOARD, groupMembers, type Group } from './board.js';
import type { GameState, Player, TradeAssets } from './types.js';

/** How much a finished street set earns for what it costs. Orange and red are landed on most (just past Jail). */
const STREET_WEIGHT: Partial<Record<Group, number>> = {
  brown: 0.6, light_blue: 1, pink: 1.1, orange: 1.35, red: 1.2, yellow: 1.1, green: 0.95, dark_blue: 1.05,
};
const STREET_GROUPS = Object.keys(STREET_WEIGHT) as Group[];

/** A set is only handed to a rival if the bot's new one is at least this fraction as strong. */
const SWAP_RATIO = 0.8;
const JAIL_CARD_VALUE = 40;
export const MAX_OFFERS = 3;

type Owners = (index: number) => string | null;

const propertyState = (state: GameState, index: number) => state.properties.find((p) => p.spaceIndex === index);
const ownersNow = (state: GameState): Owners => (i) => propertyState(state, i)?.ownerId ?? null;
const priceOf = (index: number) => BOARD[index]?.price ?? 0;
const total = (indexes: number[]) => indexes.reduce((sum, i) => sum + priceOf(i), 0);
const isBare = (state: GameState, group: Group) => groupMembers(group).every((i) => (propertyState(state, i)?.buildings ?? 0) === 0);

/** What holding this space would mean for `playerId`, given who has the rest of its group. */
export function setPosition(state: GameState, playerId: string, index: number) {
  const group = BOARD[index]?.group;
  const others = group ? groupMembers(group).filter((i) => i !== index) : [];
  const owners = others.map(ownersNow(state));
  const mine = owners.filter((o) => o === playerId).length;
  const first = owners[0];
  return {
    completes: others.length > 0 && mine === others.length,
    extends: mine > 0,
    blocks: others.length > 0 && !!first && first !== playerId && owners.every((o) => o === first),
    /** Nobody else holds any of the group, so the bot can still get all of it. */
    open: owners.every((o) => o === null || o === playerId),
  };
}

/** What a property is worth to `playerId`, in dollars. */
export function worth(state: GameState, playerId: string, index: number): number {
  const position = setPosition(state, playerId, index);
  const factor = position.completes ? 2.5 : position.blocks ? 1.6 : position.extends ? 1.3 : 1;
  return priceOf(index) * factor * (propertyState(state, index)?.mortgaged ? 0.5 : 1);
}

const fullSets = (owners: Owners, playerId: string): Group[] =>
  STREET_GROUPS.filter((g) => groupMembers(g).every((i) => owners(i) === playerId));

/** How dangerous a finished set is in the hands of someone with this much cash to build with. */
export function setPower(group: Group, cash: number): number {
  const members = groupMembers(group);
  const houseCost = BOARD[members[0] as number]?.houseCost ?? 100;
  // Three houses a street is where rents bite.
  const affordable = Math.min(1, Math.max(0, cash) / (houseCost * members.length * 3));
  return (STREET_WEIGHT[group] ?? 0) * total(members) * (0.4 + 0.6 * affordable);
}

interface Deal {
  otherId: string;
  /** What arrives. */
  gets: TradeAssets;
  /** What is handed over. */
  gives: TradeAssets;
}

export interface Verdict {
  ok: boolean;
  why: string;
  /** Sets the deal would finish, and how strong they are, for each side. */
  mine: number;
  theirs: number;
}

/** Whether a deal is good for the bot, whoever proposed it. */
export function judge(state: GameState, me: Player, deal: Deal, cashReserve: number): Verdict {
  const other = state.players.find((p) => p.id === deal.otherId) as Player;
  const before = ownersNow(state);
  const after: Owners = (i) =>
    deal.gets.properties.includes(i) ? me.id : deal.gives.properties.includes(i) ? other.id : before(i);
  const myCash = me.cash + deal.gets.cash - deal.gives.cash;
  const theirCash = other.cash - deal.gets.cash + deal.gives.cash;
  const newSets = (id: string) => fullSets(after, id).filter((g) => !fullSets(before, id).includes(g));
  const power = (groups: Group[], cash: number) => groups.reduce((sum, g) => sum + setPower(g, cash), 0);
  const gained = newSets(me.id);
  const mine = power(gained, myCash);
  const theirs = power(newSets(other.id), theirCash);
  const verdict = (ok: boolean, why: string): Verdict => ({ ok, why, mine, theirs });

  if (deal.gives.cash > me.cash) return verdict(false, 'not enough cash');
  if (fullSets(before, me.id).some((g) => !fullSets(after, me.id).includes(g))) return verdict(false, 'it breaks up a set');
  if (deal.gives.cash > 0 && myCash < cashReserve / 2) return verdict(false, 'it would leave too little cash');
  if (theirs > 0) {
    return mine > 0 && mine >= theirs * SWAP_RATIO
      ? verdict(true, `a set for a set (${Math.round(mine)} against ${Math.round(theirs)})`)
      : verdict(false, 'it would give them the stronger set');
  }

  const value = (assets: TradeAssets, of: (i: number) => number) =>
    assets.cash + assets.jailCards.length * JAIL_CARD_VALUE + assets.properties.reduce((sum, i) => sum + of(i), 0);
  if (gained.length > 0) {
    const paid = value(deal.gives, (i) => worth(state, me.id, i));
    return paid <= mine * 1.5 + total(deal.gets.properties)
      ? verdict(true, `completes a set for $${Math.round(paid)}`)
      : verdict(false, 'the set costs too much');
  }
  const gain = value(deal.gets, (i) => worth(state, me.id, i));
  const loss = value(deal.gives, (i) => {
    // The last railroad or utility is worth far more to them than its price.
    const handsOver = setPosition(state, other.id, i).completes;
    return worth(state, me.id, i) + (handsOver ? priceOf(i) * 2 : 0);
  });
  const summary = `gain ${Math.round(gain)} vs cost ${Math.round(loss)}`;
  return verdict(gain > loss * 1.05, summary);
}

export interface Offer {
  toPlayerId: string;
  toName: string;
  give: { cash: number; properties?: number[] };
  receive: { properties: number[] };
  completes: boolean;
}

/** What a sensible owner wants for `index`: more if it is part of a holding, or finishes the buyer's set. */
function likelyAsk(owners: Owners, seller: string, index: number, completes: boolean): number {
  const group = BOARD[index]?.group as Group;
  const holdsMore = groupMembers(group).some((i) => i !== index && owners(i) === seller);
  return priceOf(index) * (holdsMore ? 2 : completes ? 1.5 : 1);
}

/** What one of the bot's properties is likely worth to the player receiving it. */
function appealTo(state: GameState, playerId: string, index: number): number {
  const position = setPosition(state, playerId, index);
  return priceOf(index) * (position.completes ? 2.5 : position.extends ? 1.6 : 0.75);
}

/**
 * The best trade to propose, or null. It goes after every card a rival holds of a set the bot can finish
 * (or nearly finish), paying in cash, in a spare property, or both. `offers` counts tries per wanted
 * space, so a refused offer is raised and eventually dropped.
 */
export function findOffer(state: GameState, me: Player, cashReserve: number, offers: Map<number, number>): Offer | null {
  const owners = ownersNow(state);
  const mySets = fullSets(owners, me.id);
  const spare = state.properties.filter((p) => {
    const group = BOARD[p.spaceIndex]?.group;
    return p.ownerId === me.id && !p.mortgaged && !!group && isBare(state, group) && !mySets.includes(group);
  });
  let best: { score: number; offer: Offer } | null = null;

  for (const rival of state.players) {
    if (rival.id === me.id || rival.bankrupt || rival.left) continue;
    for (const group of STREET_GROUPS) {
      const members = groupMembers(group);
      const mine = members.filter((i) => owners(i) === me.id);
      const want = members.filter((i) => owners(i) === rival.id);
      const rest = members.filter((i) => !mine.includes(i) && !want.includes(i));
      if (mine.length === 0 || want.length === 0 || !isBare(state, group)) continue;
      if (want.some((i) => propertyState(state, i)?.mortgaged)) continue;
      // Worth pursuing if it finishes the set, or leaves one card that nobody owns yet.
      const completes = rest.length === 0;
      if (!completes && !(rest.length === 1 && owners(rest[0] as number) === null)) continue;
      const made = offers.get(want[0] as number) ?? 0;
      if (made >= MAX_OFFERS) continue;
      const ask = want.reduce((sum, i) => sum + likelyAsk(owners, rival.id, i, completes), 0);

      // Cash arms nobody, so it is tried first; once refused, a swap is preferred.
      const swaps = spare.map((p) => p.spaceIndex).filter((i) => BOARD[i]?.group !== group);
      for (const swap of [null, ...swaps]) {
        // Cash opens at an amount the owner is likely to take, so that none of the few tries is wasted.
        const cash = Math.ceil(
          swap === null
            ? Math.max(total(want) * 1.6, ask * 1.1) + total(want) * 0.4 * made
            : Math.max(0, ask * 1.1 - appealTo(state, rival.id, swap)) + total(want) * 0.25 * made,
        );
        if (me.cash - cash < (completes ? cashReserve / 2 : cashReserve)) continue;
        const gives = { cash, properties: swap === null ? [] : [swap], jailCards: [] };
        const verdict = judge(state, me, { otherId: rival.id, gets: { cash: 0, properties: want, jailCards: [] }, gives }, cashReserve);
        // A step towards a set does not pay for itself yet, so it is allowed as long as it arms nobody.
        if (completes ? !verdict.ok : verdict.theirs > 0) continue;
        const gain = completes ? verdict.mine : setPower(group, me.cash - cash) * 0.3;
        const score =
          (completes ? 10_000 : 0) - (swap === null && made > 0 ? 2_000 : 0) + gain - verdict.theirs * 0.7 - cash - (swap === null ? 0 : worth(state, me.id, swap) * 0.5);
        if (!best || score > best.score) {
          best = {
            score,
            offer: {
              toPlayerId: rival.id,
              toName: rival.name,
              give: swap === null ? { cash } : { cash, properties: [swap] },
              receive: { properties: want },
              completes,
            },
          };
        }
      }
    }
  }
  return best?.offer ?? null;
}
