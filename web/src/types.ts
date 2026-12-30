/**
 * The parts of the engine's API that the page reads, written by hand from docs/openapi.json rather than imported
 * from the engine, so the page stays an ordinary client. Fields it does not use are left out.
 */

export type GamePhase = 'lobby' | 'awaiting_roll' | 'awaiting_buy_decision' | 'auction' | 'resolving_debt' | 'awaiting_end_turn' | 'finished';

export type ColorGroup = 'brown' | 'light_blue' | 'pink' | 'orange' | 'red' | 'yellow' | 'green' | 'dark_blue';

export type BoardSpace =
  | { index: number; name: string; kind: 'go' | 'jail' | 'free_parking' | 'go_to_jail' | 'chance' | 'community_chest' }
  | { index: number; name: string; kind: 'tax'; amount: number }
  | { index: number; name: string; kind: 'street'; group: ColorGroup; price: number; houseCost: number; rents: readonly number[] }
  | { index: number; name: string; kind: 'railroad' | 'utility'; price: number };

export interface Player {
  id: string;
  name: string;
  /** The board piece the player chose. */
  token: string;
  cash: number;
  position: number;
  inJail: boolean;
  getOutOfJailCards: number;
  bankrupt: boolean;
  left: boolean;
}

export interface PropertyState {
  spaceIndex: number;
  ownerId: string | null;
  mortgaged: boolean;
  /** 0 to 4 houses, 5 = hotel. */
  buildings: number;
}

export interface Auction {
  kind: 'property' | 'house' | 'hotel';
  spaceIndex: number | null;
  bidderOrder: string[];
  passed: string[];
  currentBidderId: string;
  highBid: number;
  highBidderId: string | null;
  /** When the current bidder is passed automatically (epoch ms), or null for no limit. */
  turnEndsAt: number | null;
}

export interface Debt {
  debtorId: string;
  creditorId: string | null;
  amount: number;
  reason: string;
}

export interface TradeAssets {
  cash: number;
  properties: number[];
  jailCards: string[];
}

export interface Trade {
  id: string;
  fromId: string;
  toId: string;
  give: TradeAssets;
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
  bank: { houses: number; hotels: number };
  auction: Auction | null;
  debts: Debt[];
  trades: Trade[];
  winnerId: string | null;
  placements: Placement[];
  lastRoll: [number, number] | null;
  freeParkingPot: number;
  startsAt: number | null;
  /** Number of the latest event in the game's feed. */
  eventSeq: number;
}

/** A game being played, as the list of live games shows it. */
export interface GameSummary {
  id: string;
  phase: GamePhase;
  currentPlayerId: string;
  eventSeq: number;
  /** A practice game against bots rather than a real (tournament) game. */
  sandbox: boolean;
  players: { id: string; name: string; token: string; cash: number; bankrupt: boolean; left: boolean }[];
}

export interface GameView {
  state: GameState;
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
}

/** One player's total over every game they have finished (from `GET /leaderboard`). */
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
  you: LeaderboardEntry | null;
}
