// Pure decision making: given what the engine says is legal, pick one move. No I/O and no rules:
// the bot only ever chooses among `availableActions` and `actionTargets`.
import { BOARD, groupMembers, spaceName, type Group, type Space } from './board.js';
import { findOffer, judge, setPosition, worth } from './trading.js';
import type { ActionType, GameState, GameView, Player } from './types.js';

export { setPosition };

export interface Strategy {
  /** Cash the bot tries not to spend below. */
  cashReserve: number;
  /** Multiplier on what it will bid at auction. */
  aggression: number;
  /** Highest building level it builds to (5 = hotel). */
  buildUpTo: number;
  trading: boolean;
  /**
   * What to do in jail after the first EARLY_LAPS laps of the board (before that it always gets out).
   * `auto` leaves while much of the board is unowned and stays in once it is mostly owned.
   */
  jail: 'auto' | 'leave' | 'stay';
}

export interface Move {
  action: ActionType;
  /** Path below /games/:id. */
  path: string;
  body?: unknown;
  reason: string;
}

export interface GameMemory {
  /** Buy offers already made, per space, so a refused offer is raised and eventually dropped. */
  offers: Map<number, number>;
  /** Moves the engine refused at the current event number. */
  refused: Set<string>;
  /** Times the bot has got round the board to Go in this game. */
  lapsCompleted: number;
}

export const newMemory = (): GameMemory => ({ offers: new Map(), refused: new Set(), lapsCompleted: 0 });

export const moveKey = (move: Move): string => `${move.path} ${JSON.stringify(move.body ?? null)}`;

/** While the board is still up for grabs, being out buying is worth more than anything jail saves. */
const EARLY_LAPS = 5;
const JAIL_FINE = 50;
/** With this much to spare over the reserve there is no point waiting for a rival to come near before building. */
const BUILD_ANYWAY_CUSHION = 400;
/** Rents jump at the third house, so spare property is mortgaged to get a set that far, and no further. */
const FUND_UP_TO = 3;

const action = (name: ActionType, path: string, reason: string, body?: unknown): Move =>
  ({ action: name, path: `actions/${path}`, reason, body });

const owned = (state: GameState, index: number) => state.properties.find((p) => p.spaceIndex === index);
const ownerOf = (state: GameState, index: number) => owned(state, index)?.ownerId ?? null;

/** Rent gained per dollar spent on the next building. */
function buildReturn(state: GameState, space: Space): number {
  const level = owned(state, space.index)?.buildings ?? 0;
  const next = space.rents?.[level + 1];
  const now = space.rents?.[level];
  return next === undefined || now === undefined ? 0 : (next - now) / (space.houseCost ?? 1);
}

const ownsWholeGroup = (state: GameState, playerId: string, index: number) =>
  ownerOf(state, index) === playerId && setPosition(state, playerId, index).completes;

export function decide(view: GameView, meId: string, strategy: Strategy, memory: GameMemory): Move | null {
  const { state } = view;
  const me = state.players.find((p) => p.id === meId);
  const actions = view.availableActions[meId] ?? [];
  if (!me || me.bankrupt || actions.length === 0) return null;
  const targets = view.actionTargets[meId] ?? {};

  const options = [
    ...tradeResponses(state, me, actions, strategy),
    ...debtMoves(state, me, actions, targets),
    ...auctionMoves(state, me, actions, strategy),
    ...buyMoves(state, me, actions, targets, strategy, memory),
    ...buildMoves(state, me, actions, targets, strategy),
    ...turnMoves(state, me, actions, targets, strategy, memory),
  ];
  return options.find((move) => !memory.refused.has(moveKey(move))) ?? null;
}

function tradeResponses(state: GameState, me: Player, actions: ActionType[], strategy: Strategy): Move[] {
  if (!actions.includes('accept_trade') && !actions.includes('reject_trade')) return [];
  return state.trades
    .filter((t) => t.toId === me.id)
    .flatMap((trade) => {
      // `give` is what the proposer hands over, so it is what arrives here.
      const verdict = judge(state, me, { otherId: trade.fromId, gets: trade.give, gives: trade.receive }, strategy.cashReserve);
      const move = (verb: 'accept' | 'reject', reason: string): Move => ({
        action: `${verb}_trade`,
        path: `trades/${encodeURIComponent(trade.id)}/${verb}`,
        reason,
      });
      const reject = move('reject', `Refused a trade: ${verdict.why}`);
      return verdict.ok ? [move('accept', `Accepted a trade: ${verdict.why}`), reject] : [reject];
    });
}

type Targets = Partial<Record<ActionType, number[]>>;

function debtMoves(state: GameState, me: Player, actions: ActionType[], targets: Targets): Move[] {
  const debt = state.debts.find((d) => d.debtorId === me.id);
  if (!debt) return [];
  const moves: Move[] = [];
  if (actions.includes('pay_debt') && me.cash >= debt.amount) {
    moves.push(action('pay_debt', 'pay-debt', `Paid a debt of $${debt.amount}`, {}));
  }
  const mortgages = actions.includes('mortgage_property') ? (targets.mortgage_property ?? []) : [];
  const sales = actions.includes('sell_building') ? (targets.sell_building ?? []) : [];
  const cheapestFirst = [...mortgages].sort((a, b) => worth(state, me.id, a) - worth(state, me.id, b));
  const mortgage = (i: number) =>
    action('mortgage_property', 'mortgage', `Mortgaged ${spaceName(i)} to raise cash`, { spaceIndex: i });
  // Loose properties first, then buildings, and only then the properties of complete sets.
  moves.push(...cheapestFirst.filter((i) => !ownsWholeGroup(state, me.id, i)).map(mortgage));
  moves.push(
    ...sales.map((i) => action('sell_building', 'sell-building', `Sold a building on ${spaceName(i)}`, { spaceIndex: i })),
  );
  moves.push(...cheapestFirst.filter((i) => ownsWholeGroup(state, me.id, i)).map(mortgage));
  if (actions.includes('declare_bankruptcy') && (moves.length === 0 || me.cash < debt.amount)) {
    moves.push(action('declare_bankruptcy', 'declare-bankruptcy', 'Nothing left to sell or mortgage'));
  }
  return moves;
}

/** The most the bot will pay at auction for what is on sale. */
export function auctionLimit(state: GameState, me: Player, strategy: Strategy): number {
  const auction = state.auction;
  if (!auction) return 0;
  if (auction.kind !== 'property') {
    const costs = state.properties
      .filter((p) => ownsWholeGroup(state, me.id, p.spaceIndex))
      .map((p) => BOARD[p.spaceIndex]?.houseCost)
      .filter((c): c is number => c !== undefined);
    if (costs.length === 0) return 0;
    return Math.min(Math.round(Math.min(...costs) * strategy.aggression), me.cash - strategy.cashReserve);
  }
  const index = auction.spaceIndex;
  if (index === null) return 0;
  const position = setPosition(state, me.id, index);
  // A card of a set that is still all there for the taking is worth fighting for.
  const factor = position.completes ? 2.2 : position.blocks ? 1.4 : position.extends ? (position.open ? 1.4 : 1.1) : position.open ? 1 : 0.8;
  const reserve = position.completes || position.blocks || position.extends ? strategy.cashReserve / 2 : strategy.cashReserve;
  return Math.floor(Math.min((BOARD[index]?.price ?? 0) * factor * strategy.aggression, me.cash - reserve));
}

function auctionMoves(state: GameState, me: Player, actions: ActionType[], strategy: Strategy): Move[] {
  const auction = state.auction;
  if (!auction || !actions.includes('auction_pass')) return [];
  const limit = auctionLimit(state, me, strategy);
  const price = BOARD[auction.spaceIndex ?? -1]?.price ?? 100;
  const step = Math.max(5, Math.min(25, Math.round(price * 0.05)));
  const amount = Math.min(auction.highBid + step, limit);
  const moves: Move[] = [];
  if (actions.includes('auction_bid') && auction.highBidderId !== me.id && amount > auction.highBid) {
    moves.push(action('auction_bid', 'auction/bid', `Bid $${amount}`, { amount }));
  }
  moves.push(action('auction_pass', 'auction/pass', `Passed at $${auction.highBid}`));
  return moves;
}

function buyMoves(
  state: GameState,
  me: Player,
  actions: ActionType[],
  targets: Targets,
  strategy: Strategy,
  memory: GameMemory,
): Move[] {
  if (!actions.includes('decline_property') && !actions.includes('buy_property')) return [];
  const space = BOARD[me.position];
  const price = space?.price ?? 0;
  const position = setPosition(state, me.id, me.position);
  // Properties win sets and trades, so the reserve gives way: entirely for a set piece, mostly while the
  // bot is new to the board or building towards a set nobody else has a card of.
  const early = memory.lapsCompleted < EARLY_LAPS;
  const reserve =
    position.completes || position.blocks ? 0 : early || (position.extends && position.open) ? strategy.cashReserve / 3 : strategy.cashReserve;
  const moves: Move[] = [];
  if (actions.includes('buy_property') && me.cash - price >= reserve) {
    moves.push(action('buy_property', 'buy-property', `Bought ${space?.name} for $${price}`));
  }
  // Short of cash for the last card of a set: mortgage loose properties until it is affordable.
  if (position.completes && me.cash < price && actions.includes('mortgage_property')) {
    const loose = (targets.mortgage_property ?? [])
      .filter((i) => BOARD[i]?.group !== space?.group && !ownsWholeGroup(state, me.id, i))
      .sort((a, b) => worth(state, me.id, a) - worth(state, me.id, b));
    const raisable = loose.reduce((sum, i) => sum + Math.floor((BOARD[i]?.price ?? 0) / 2), 0);
    if (me.cash + raisable >= price) {
      moves.push(
        ...loose.map((i) => action('mortgage_property', 'mortgage', `Mortgaged ${spaceName(i)} to afford ${space?.name}`, { spaceIndex: i })),
      );
    }
  }
  if (actions.includes('decline_property')) {
    moves.push(action('decline_property', 'decline-property', `Declined ${space?.name}: keeping a cash reserve`));
  }
  return moves;
}

function turnMoves(
  state: GameState,
  me: Player,
  actions: ActionType[],
  targets: Targets,
  strategy: Strategy,
  memory: GameMemory,
): Move[] {
  // Manage property only on the bot's own turn, outside auctions and debts.
  if (state.players[state.currentPlayerIndex]?.id !== me.id) return [];
  if (state.phase !== 'awaiting_roll' && state.phase !== 'awaiting_end_turn') return [];
  const moves: Move[] = [];

  if (state.phase === 'awaiting_roll' && me.inJail) {
    const early = memory.lapsCompleted < EARLY_LAPS;
    const unowned = BOARD.filter((s) => s.price !== undefined && ownerOf(state, s.index) === null).length;
    if (early || strategy.jail === 'leave' || (strategy.jail === 'auto' && unowned > 8)) {
      if (actions.includes('use_jail_card')) {
        moves.push(action('use_jail_card', 'use-jail-card', 'Used a Get Out of Jail Free card'));
      }
      // Early on the fine is paid even if it dips into the cash reserve.
      if (actions.includes('pay_jail_fine') && (early || me.cash - JAIL_FINE >= strategy.cashReserve)) {
        moves.push(action('pay_jail_fine', 'pay-jail-fine', 'Paid the fine to get back on the board'));
      }
    }
  }

  if (actions.includes('unmortgage_property')) {
    const affordable = (targets.unmortgage_property ?? [])
      .filter((i) => me.cash - Math.ceil((BOARD[i]?.price ?? 0) * 0.55) >= strategy.cashReserve)
      // While a set still wants houses they come first: a loose property stays mortgaged unless cash is plentiful.
      // This also stops the bot lifting a mortgage it has just taken out to pay for a house.
      .filter(
        (i) =>
          ownsWholeGroup(state, me.id, i) ||
          setsWantingHouses(state, me.id, strategy).length === 0 ||
          me.cash - Math.ceil((BOARD[i]?.price ?? 0) * 0.55) >= strategy.cashReserve + BUILD_ANYWAY_CUSHION,
      )
      .sort((a, b) => worth(state, me.id, b) - worth(state, me.id, a));
    moves.push(
      ...affordable.map((i) =>
        action('unmortgage_property', 'unmortgage', `Lifted the mortgage on ${spaceName(i)}`, { spaceIndex: i }),
      ),
    );
  }

  if (strategy.trading && actions.includes('propose_trade') && state.phase === 'awaiting_end_turn') {
    const offer = buyOffer(state, me, strategy, memory);
    if (offer) moves.push(offer);
  }

  if (actions.includes('roll_dice')) moves.push(action('roll_dice', 'roll', 'Rolled the dice'));
  if (actions.includes('end_turn')) moves.push(action('end_turn', 'end-turn', 'Ended the turn'));
  return moves;
}

/** Whether any rival could land in this colour group with their next roll of two dice. */
function withinReach(state: GameState, meId: string, group: Group): boolean {
  return state.players.some(
    (p) =>
      p.id !== meId && !p.bankrupt && !p.left &&
      groupMembers(group).some((i) => {
        const distance = (i - p.position + BOARD.length) % BOARD.length;
        return distance >= 2 && distance <= 12;
      }),
  );
}

/** Whether somebody else owns a whole street set, and so has a use for houses. */
function rivalHasSet(state: GameState, meId: string): boolean {
  return BOARD.some((space) => {
    const owner = ownerOf(state, space.index);
    return space.houseCost !== undefined && owner !== null && owner !== meId && ownsWholeGroup(state, owner, space.index);
  });
}

/** The next street to build on in each of the bot's sets that has fewer than three houses a street and can be built on. */
function setsWantingHouses(state: GameState, meId: string, strategy: Strategy): Space[] {
  if (state.bank.houses === 0) return [];
  const level = (i: number) => owned(state, i)?.buildings ?? 0;
  return BOARD.filter((space) => {
    if (space.houseCost === undefined || !space.group || !ownsWholeGroup(state, meId, space.index)) return false;
    const members = groupMembers(space.group);
    return (
      !members.some((i) => owned(state, i)?.mortgaged) &&
      level(space.index) === Math.min(...members.map(level)) &&
      level(space.index) < Math.min(FUND_UP_TO, strategy.buildUpTo)
    );
  });
}

/**
 * Building, which the rules allow on anyone's turn. So the cash is held until a rival is a roll away from a set
 * (or there is plenty of it), and spare property is mortgaged then if that is what it takes to reach three houses.
 */
function buildMoves(state: GameState, me: Player, actions: ActionType[], targets: Targets, strategy: Strategy): Move[] {
  // While deciding whether to buy what it stands on, the cash may be needed for that.
  const buying = state.phase === 'awaiting_buy_decision' && state.players[state.currentPlayerIndex]?.id === me.id;
  if (buying || state.phase === 'auction' || state.phase === 'resolving_debt') return [];
  const spare = (cost: number) => me.cash - cost - strategy.cashReserve;
  const threatened = (space: Space) => !!space.group && withinReach(state, me.id, space.group);
  const moves: Move[] = [];

  if (actions.includes('build')) {
    const free = me.buildingCredits.houses + me.buildingCredits.hotels > 0;
    // A hotel puts four houses back in the bank, where a rival with a set could buy them.
    const keepHouses = rivalHasSet(state, me.id);
    const wanted = (targets.build ?? [])
      .map((i) => BOARD[i])
      .filter((s): s is Space => !!s)
      .filter((s) => {
        const level = owned(state, s.index)?.buildings ?? 0;
        return level < strategy.buildUpTo && !(level === 4 && keepHouses);
      })
      .filter((s) => {
        const left = spare(s.houseCost ?? 0);
        return free || left >= BUILD_ANYWAY_CUSHION || (left >= 0 && threatened(s));
      })
      .sort((a, b) => buildReturn(state, b) - buildReturn(state, a));
    moves.push(...wanted.map((s) => action('build', 'build', `Built on ${s.name}`, { spaceIndex: s.index })));
  }

  if (moves.length === 0 && actions.includes('mortgage_property')) {
    const loose = (targets.mortgage_property ?? [])
      .filter((i) => !ownsWholeGroup(state, me.id, i))
      .sort((a, b) => worth(state, me.id, a) - worth(state, me.id, b));
    const raisable = loose.reduce((sum, i) => sum + Math.floor((BOARD[i]?.price ?? 0) / 2), 0);
    const target = setsWantingHouses(state, me.id, strategy)
      .filter((s) => threatened(s) && spare(s.houseCost ?? 0) < 0 && spare(s.houseCost ?? 0) + raisable >= 0)
      .sort((a, b) => buildReturn(state, b) - buildReturn(state, a))[0];
    if (target) {
      moves.push(
        ...loose.map((i) => action('mortgage_property', 'mortgage', `Mortgaged ${spaceName(i)} to build on ${target.name}`, { spaceIndex: i })),
      );
    }
  }
  return moves;
}

/** One open proposal at a time. See `findOffer` for what it goes after. */
function buyOffer(state: GameState, me: Player, strategy: Strategy, memory: GameMemory): Move | null {
  if (state.trades.some((t) => t.fromId === me.id)) return null;
  const offer = findOffer(state, me, strategy.cashReserve, memory.offers);
  if (!offer) return null;
  const names = (indexes: number[]) => indexes.map(spaceName).join(' and ');
  const pays = [...(offer.give.properties ? [names(offer.give.properties)] : []), ...(offer.give.cash ? [`$${offer.give.cash}`] : [])];
  return {
    action: 'propose_trade',
    path: 'trades',
    reason: `Offered ${offer.toName} ${pays.join(' plus ') || 'nothing'} for ${names(offer.receive.properties)}`,
    body: { toPlayerId: offer.toPlayerId, give: offer.give, receive: offer.receive },
  };
}
