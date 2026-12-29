/**
 * The parts of the engine's API that the bot reads. Written by hand from docs/openapi.json rather than
 * imported from the engine, so the bot stays an ordinary client. Fields the bot does not use are left out.
 */

export type GamePhase = 'lobby' | 'awaiting_roll' | 'awaiting_buy_decision' | 'auction' | 'resolving_debt' | 'awaiting_end_turn' | 'finished';

export type ActionType =
  | 'start_game' | 'roll_dice' | 'buy_property' | 'decline_property' | 'mortgage_property' | 'unmortgage_property'
  | 'build' | 'sell_building' | 'auction_bid' | 'auction_pass' | 'pay_jail_fine' | 'use_jail_card' | 'propose_trade'
  | 'accept_trade' | 'reject_trade' | 'cancel_trade' | 'pay_debt' | 'declare_bankruptcy' | 'end_turn' | 'leave_game';

/** The actions that apply to a chosen space, which `actionTargets` lists the legal spaces for. */
export type TargetAction = 'mortgage_property' | 'unmortgage_property' | 'build' | 'sell_building';

export interface Player {
  id: string;
  name: string;
  cash: number;
  position: number;
  inJail: boolean;
  getOutOfJailCards: number;
  bankrupt: boolean;
  left: boolean;
}

export interface PropertyState {
  spaceIndex: number;
  /** null while the bank holds it. */
  ownerId: string | null;
  mortgaged: boolean;
  buildings: number;
}

export interface Auction {
  kind: 'property' | 'house' | 'hotel';
  spaceIndex: number | null;
  currentBidderId: string;
  highBid: number;
  highBidderId: string | null;
}

export interface Debt {
  debtorId: string;
  creditorId: string | null;
  amount: number;
  reason: string;
}

/** What one side of a trade hands over. */
export interface TradeAssets {
  cash: number;
  /** Space indices of streets, railroads and utilities. */
  properties: number[];
  /** Which decks' Get Out of Jail Free cards. */
  jailCards: string[];
}

export interface Trade {
  id: string;
  /** The proposer. */
  fromId: string;
  /** The player it was offered to. */
  toId: string;
  /** What the proposer hands over. */
  give: TradeAssets;
  /** What the proposer asks for. */
  receive: TradeAssets;
}

export interface Placement {
  playerId: string;
  name: string;
  place: number;
  points: number;
}

export interface GameState {
  id: string;
  phase: GamePhase;
  players: Player[];
  currentPlayerIndex: number;
  properties: PropertyState[];
  auction: Auction | null;
  debts: Debt[];
  trades: Trade[];
  winnerId: string | null;
  placements: Placement[];
  /** Number of the latest event in the game's feed. */
  eventSeq: number;
}

/** What every game response carries: the state, and what each player may do right now. */
export interface GameView {
  state: GameState;
  availableActions: Record<string, ActionType[]>;
  actionTargets: Record<string, Partial<Record<TargetAction, number[]>>>;
}

export interface GameEvent {
  type: string;
  [field: string]: unknown;
}

export interface EventRecord {
  seq: number;
  at: number;
  event: GameEvent;
}

export interface EventFeed {
  events: EventRecord[];
  lastSeq: number;
}

export interface Registration {
  playerId: string;
  name: string;
  token: string;
  tokenExpiresAt: number | null;
}

export interface Me {
  playerId: string;
  name: string;
  tokenExpiresAt: number | null;
  /** The unfinished game this player is in, or null if free to join one. */
  activeGameId: string | null;
}

export interface LeaderboardEntry {
  rank: number;
  playerId: string;
  name: string;
  points: number;
  games: number;
  wins: number;
}

export interface Leaderboard {
  entries: LeaderboardEntry[];
  total: number;
  /** The caller's own row, or null until they have finished a game. */
  you: LeaderboardEntry | null;
}

/** The result of an action: the new game view plus the events it produced. */
export type ActionResult = GameView & { events: EventRecord['event'][] };
export type JoinResult = ActionResult & { playerId: string };
