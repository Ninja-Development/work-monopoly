// The parts of the API this app reads, as described in docs/openapi.json.

export type Phase =
  | 'lobby'
  | 'awaiting_roll'
  | 'awaiting_buy_decision'
  | 'auction'
  | 'resolving_debt'
  | 'awaiting_end_turn'
  | 'finished';

export type ActionType =
  | 'start_game' | 'roll_dice' | 'buy_property' | 'decline_property' | 'mortgage_property'
  | 'unmortgage_property' | 'build' | 'sell_building' | 'auction_bid' | 'auction_pass'
  | 'pay_jail_fine' | 'use_jail_card' | 'propose_trade' | 'accept_trade' | 'reject_trade'
  | 'cancel_trade' | 'pay_debt' | 'declare_bankruptcy' | 'end_turn' | 'leave_game';

export type Deck = 'chance' | 'community_chest';

export interface Player {
  id: string;
  name: string;
  token: string;
  cash: number;
  position: number;
  inJail: boolean;
  getOutOfJailCards: number;
  buildingCredits: { houses: number; hotels: number };
  bankrupt: boolean;
  left: boolean;
  bot: boolean;
}

export interface Property {
  spaceIndex: number;
  ownerId: string | null;
  mortgaged: boolean;
  buildings: number;
}

export interface TradeAssets {
  cash: number;
  properties: number[];
  jailCards: Deck[];
}

export interface Trade {
  id: string;
  fromId: string;
  toId: string;
  give: TradeAssets;
  receive: TradeAssets;
}

export interface GameState {
  id: string;
  phase: Phase;
  players: Player[];
  currentPlayerIndex: number;
  properties: Property[];
  bank: { houses: number; hotels: number };
  debts: { debtorId: string; amount: number }[];
  trades: Trade[];
  auction?: {
    kind: 'property' | 'house' | 'hotel';
    spaceIndex: number | null;
    currentBidderId: string;
    highBid: number;
    highBidderId: string | null;
  } | null;
  lastRoll?: [number, number] | null;
  winnerId?: string | null;
  eliminated?: string[];
  placements?: { playerId: string; place: number; points: number }[];
  eventSeq: number;
  startsAt?: number | null;
  options: { sandbox: boolean };
}

export interface GameView {
  state: GameState;
  availableActions: Record<string, ActionType[]>;
  actionTargets: Record<string, Partial<Record<ActionType, number[]>>>;
}

export interface GameEvent {
  type: string;
  [field: string]: unknown;
}

export interface EventFeed {
  events: { seq: number; at: number; event: GameEvent }[];
  lastSeq: number;
}
