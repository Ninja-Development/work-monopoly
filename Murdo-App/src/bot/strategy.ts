// Pure decision making: given what the engine says is legal, pick one move. No I/O and no rules:
// the bot only ever chooses among `availableActions` and `actionTargets`.
import { BOARD, groupMembers, spaceName, type Space } from './board.js';
import type { ActionType, GameState, GameView, Player, TradeAssets } from './types.js';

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

const MAX_OFFERS = 3;
/** While the board is still up for grabs, being out buying is worth more than anything jail saves. */
const EARLY_LAPS = 5;
const JAIL_FINE = 50;
const JAIL_CARD_VALUE = 40;

const action = (name: ActionType, path: string, reason: string, body?: unknown): Move =>
  ({ action: name, path: `actions/${path}`, reason, body });

const owned = (state: GameState, index: number) => state.properties.find((p) => p.spaceIndex === index);
const ownerOf = (state: GameState, index: number) => owned(state, index)?.ownerId ?? null;

/** What holding this space would mean for `playerId`, given who has the rest of its group. */
export function setPosition(state: GameState, playerId: string, index: number) {
  const group = BOARD[index]?.group;
  const others = group ? groupMembers(group).filter((i) => i !== index) : [];
  const owners = others.map((i) => ownerOf(state, i));
  const mine = owners.filter((o) => o === playerId).length;
  const first = owners[0];
  return {
    completes: others.length > 0 && mine === others.length,
    extends: mine > 0,
    blocks: others.length > 0 && !!first && first !== playerId && owners.every((o) => o === first),
  };
}

/** What a property is worth to `playerId`, in dollars. */
function worth(state: GameState, playerId: string, index: number): number {
  const price = BOARD[index]?.price ?? 0;
  const position = setPosition(state, playerId, index);
  const factor = position.completes ? 2.5 : position.blocks ? 1.6 : position.extends ? 1.3 : 1;
  return price * factor * (owned(state, index)?.mortgaged ? 0.5 : 1);
}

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
    ...buyMoves(state, me, actions, strategy),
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
      const value = (assets: TradeAssets, of: (i: number) => number) =>
        assets.cash + assets.jailCards.length * JAIL_CARD_VALUE + assets.properties.reduce((sum, i) => sum + of(i), 0);
      const gain = value(trade.give, (i) => worth(state, me.id, i));
      const loss = value(trade.receive, (i) => {
        // Handing someone the last piece of a set is worth far more to them than its price.
        const handsOverSet = setPosition(state, trade.fromId, i).completes;
        return worth(state, me.id, i) + (handsOverSet ? (BOARD[i]?.price ?? 0) * 2 : 0);
      });
      const affordable = trade.receive.cash === 0 || me.cash - trade.receive.cash >= strategy.cashReserve / 2;
      const move = (verb: 'accept' | 'reject', reason: string): Move => ({
        action: `${verb}_trade`,
        path: `trades/${encodeURIComponent(trade.id)}/${verb}`,
        reason,
      });
      const reject = move('reject', `Refused a trade: gain ${Math.round(gain)} vs cost ${Math.round(loss)}`);
      return trade.receive.cash <= me.cash && affordable && gain > loss * 1.05
        ? [move('accept', `Accepted a trade: gain ${Math.round(gain)} vs cost ${Math.round(loss)}`), reject]
        : [reject];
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
  const factor = position.completes ? 1.8 : position.blocks ? 1.4 : position.extends ? 1.1 : 0.8;
  const reserve = position.completes || position.blocks ? strategy.cashReserve / 2 : strategy.cashReserve;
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

function buyMoves(state: GameState, me: Player, actions: ActionType[], strategy: Strategy): Move[] {
  if (!actions.includes('decline_property') && !actions.includes('buy_property')) return [];
  const space = BOARD[me.position];
  const price = space?.price ?? 0;
  const position = setPosition(state, me.id, me.position);
  const reserve = position.completes || position.blocks ? 0 : strategy.cashReserve;
  const moves: Move[] = [];
  if (actions.includes('buy_property') && me.cash - price >= reserve) {
    moves.push(action('buy_property', 'buy-property', `Bought ${space?.name} for $${price}`));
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
      .sort((a, b) => worth(state, me.id, b) - worth(state, me.id, a));
    moves.push(
      ...affordable.map((i) =>
        action('unmortgage_property', 'unmortgage', `Lifted the mortgage on ${spaceName(i)}`, { spaceIndex: i }),
      ),
    );
  }

  if (actions.includes('build')) {
    const wanted = (targets.build ?? [])
      .map((i) => BOARD[i])
      .filter((s): s is Space => !!s)
      .filter((s) => (owned(state, s.index)?.buildings ?? 0) < strategy.buildUpTo)
      .filter((s) => me.buildingCredits.houses + me.buildingCredits.hotels > 0 || me.cash - (s.houseCost ?? 0) >= strategy.cashReserve)
      .sort((a, b) => buildReturn(state, b) - buildReturn(state, a));
    moves.push(...wanted.map((s) => action('build', 'build', `Built on ${s.name}`, { spaceIndex: s.index })));
  }

  if (strategy.trading && actions.includes('propose_trade') && state.phase === 'awaiting_end_turn') {
    const offer = buyOffer(state, me, strategy, memory);
    if (offer) moves.push(offer);
  }

  if (actions.includes('roll_dice')) moves.push(action('roll_dice', 'roll', 'Rolled the dice'));
  if (actions.includes('end_turn')) moves.push(action('end_turn', 'end-turn', 'Ended the turn'));
  return moves;
}

/** A cash offer for the one property that would complete a set, one open proposal at a time. */
function buyOffer(state: GameState, me: Player, strategy: Strategy, memory: GameMemory): Move | null {
  if (state.trades.some((t) => t.fromId === me.id)) return null;
  for (const { spaceIndex, ownerId, mortgaged } of state.properties) {
    const space = BOARD[spaceIndex];
    const seller = state.players.find((p) => p.id === ownerId);
    if (!space?.group || !seller || seller.id === me.id || seller.bankrupt) continue;
    if (mortgaged || !setPosition(state, me.id, spaceIndex).completes) continue;
    if (groupMembers(space.group).some((i) => (owned(state, i)?.buildings ?? 0) > 0)) continue;
    const made = memory.offers.get(spaceIndex) ?? 0;
    const cash = Math.round((space.price ?? 0) * (1.6 + 0.4 * made));
    if (made >= MAX_OFFERS || me.cash - cash < strategy.cashReserve) continue;
    return {
      action: 'propose_trade',
      path: 'trades',
      reason: `Offered ${seller.name} $${cash} for ${space.name}`,
      body: { toPlayerId: seller.id, give: { cash }, receive: { properties: [spaceIndex] } },
    };
  }
  return null;
}
