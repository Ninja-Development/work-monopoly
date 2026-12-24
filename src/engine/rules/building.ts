import { BOARD, spacesInGroup } from '../data/board.js';
import { EngineError } from '../errors.js';
import { debtOf, getPlayer, getProperty, requireSpendable, updatePlayer, updateProperty } from '../state.js';
import type { ActionResult, GameState, PlayerId } from '../types.js';
import { startBuildingAuction } from './auction.js';
import { ownsFullSet } from './rent.js';

type StreetSpace = Extract<(typeof BOARD)[number], { kind: 'street' }>;
type Kind = 'house' | 'hotel';

const HOTEL = 5;

interface Options {
  /** Skip the check that the bank has the building (used to count who wants one). */
  ignoreSupply?: boolean;
  /** Skip the check that the player can afford it. */
  ignoreCash?: boolean;
}

function ownedStreet(state: GameState, playerId: PlayerId, spaceIndex: number) {
  const space = BOARD[spaceIndex];
  const prop = getProperty(state, spaceIndex);
  if (!space || !prop) throw new EngineError('NOT_OWNER', 'That space is not a property');
  if (prop.ownerId !== playerId) throw new EngineError('NOT_OWNER', `You do not own ${space.name}`);
  if (space.kind !== 'street') throw new EngineError('CANNOT_BUILD', 'Only streets can have buildings');
  const group = spacesInGroup(space.group).map((s) => getProperty(state, s.index)!);
  return { space: space as StreetSpace, prop, group };
}

/** The kind of building the next one on this street would be. */
const kindFor = (buildings: number): Kind => (buildings === HOTEL - 1 ? 'hotel' : 'house');
const creditKey = (kind: Kind) => (kind === 'house' ? 'houses' : 'hotels');

export function validateBuild(state: GameState, playerId: PlayerId, spaceIndex: number, opts: Options = {}): StreetSpace {
  const { space, prop, group } = ownedStreet(state, playerId, spaceIndex);
  if (!ownsFullSet(state, playerId, space)) {
    throw new EngineError('CANNOT_BUILD', 'You must own every street in the colour group to build');
  }
  if (group.some((p) => p.mortgaged)) {
    throw new EngineError('CANNOT_BUILD', 'You cannot build while a street in the colour group is mortgaged');
  }
  if (prop.buildings >= HOTEL) throw new EngineError('CANNOT_BUILD', `${space.name} already has a hotel`);
  if (prop.buildings > Math.min(...group.map((p) => p.buildings))) {
    throw new EngineError('MUST_BUILD_EVENLY', 'Build evenly: add to the street with the fewest buildings first');
  }
  if (state.phase === 'auction') throw new EngineError('INVALID_PHASE', 'You cannot build while an auction is running');
  if (debtOf(state, playerId)) throw new EngineError('INVALID_PHASE', 'You cannot build while you owe a debt');

  // A building won at auction is placed for free.
  const kind = kindFor(prop.buildings);
  if (getPlayer(state, playerId).buildingCredits[creditKey(kind)] > 0) return space;

  if (!opts.ignoreSupply && state.bank[creditKey(kind)] < 1) {
    throw new EngineError('NO_BUILDINGS_AVAILABLE', `The bank has no ${kind}s left`);
  }
  if (!opts.ignoreCash) requireSpendable(state, playerId, space.houseCost, `A building on ${space.name}`);
  return space;
}

export function validateSellBuilding(state: GameState, playerId: PlayerId, spaceIndex: number): StreetSpace {
  const { space, prop, group } = ownedStreet(state, playerId, spaceIndex);
  if (prop.buildings === 0) throw new EngineError('NO_BUILDINGS', `${space.name} has no buildings to sell`);
  if (prop.buildings < Math.max(...group.map((p) => p.buildings))) {
    throw new EngineError('MUST_SELL_EVENLY', 'Sell evenly: sell from the street with the most buildings first');
  }
  return space;
}

/** Whether the player could build a `kind` somewhere right now if the bank had one (and who is not already holding one). */
function wantsToBuild(state: GameState, playerId: PlayerId, kind: Kind): boolean {
  const player = getPlayer(state, playerId);
  if (player.bankrupt || player.buildingCredits[creditKey(kind)] > 0) return false;
  return state.properties.some((p) => {
    if (p.ownerId !== playerId || kindFor(p.buildings) !== kind) return false;
    try {
      validateBuild(state, playerId, p.spaceIndex, { ignoreSupply: true });
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * Builds a house or hotel. If the bank is short of that building, so that fewer are left than there
 * are players who want one, the bank auctions it instead (the winner gets a credit to build with).
 */
export function build(state: GameState, playerId: PlayerId, spaceIndex: number): ActionResult {
  const space = validateBuild(state, playerId, spaceIndex);
  const prop = getProperty(state, spaceIndex)!;
  const level = prop.buildings + 1;
  const kind = kindFor(prop.buildings);
  const key = creditKey(kind);
  const player = getPlayer(state, playerId);

  if (player.buildingCredits[key] > 0) {
    // Place a building won at auction: no cost, and it was already taken from the bank's supply.
    const bank = level === HOTEL ? { ...state.bank, houses: state.bank.houses + 4 } : state.bank;
    const used = updatePlayer({ ...state, bank }, playerId, (p) => ({
      ...p,
      buildingCredits: { ...p.buildingCredits, [key]: p.buildingCredits[key] - 1 },
    }));
    return {
      state: updateProperty(used, spaceIndex, { buildings: level }),
      events: [{ type: 'building_built', playerId, spaceIndex, buildings: level, cost: 0 }],
    };
  }

  const supply = state.bank[key];
  const bidders = state.players.filter((p) => wantsToBuild(state, p.id, kind)).map((p) => p.id);
  if (supply < bidders.length) return startBuildingAuction(state, kind, playerId, bidders);

  // A hotel replaces four houses, which go back to the bank.
  const bank =
    level === HOTEL
      ? { houses: state.bank.houses + 4, hotels: state.bank.hotels - 1 }
      : { houses: state.bank.houses - 1, hotels: state.bank.hotels };
  const paid = updatePlayer(state, playerId, (p) => ({ ...p, cash: p.cash - space.houseCost }));
  const next = updateProperty({ ...paid, bank }, spaceIndex, { buildings: level });
  return { state: next, events: [{ type: 'building_built', playerId, spaceIndex, buildings: level, cost: space.houseCost }] };
}

/**
 * Sells one building back to the bank for half its cost.
 * Selling a hotel returns it and puts four houses back, if the bank has them. If the bank
 * is short of houses, the street drops to however many are available and the rest are sold.
 */
export function sellBuilding(state: GameState, playerId: PlayerId, spaceIndex: number): ActionResult {
  const space = validateSellBuilding(state, playerId, spaceIndex);
  const before = getProperty(state, spaceIndex)!.buildings;
  const half = space.houseCost / 2;

  let after: number;
  let bank = state.bank;
  let refund: number;
  if (before === HOTEL) {
    after = Math.min(4, state.bank.houses);
    refund = half * (1 + (4 - after)); // the hotel, plus any houses that can't be placed
    bank = { houses: state.bank.houses - after, hotels: state.bank.hotels + 1 };
  } else {
    after = before - 1;
    refund = half;
    bank = { houses: state.bank.houses + 1, hotels: state.bank.hotels };
  }
  const paid = updatePlayer(state, playerId, (p) => ({ ...p, cash: p.cash + refund }));
  const next = updateProperty({ ...paid, bank }, spaceIndex, { buildings: after });
  return { state: next, events: [{ type: 'building_sold', playerId, spaceIndex, buildings: after, refund }] };
}
