// The shape of the engine's public game view, as far as the checks read it.
export interface Player { id: string; name: string; cash: number; position: number; inJail: boolean; jailTurns: number; getOutOfJailCards: number; buildingCredits: { houses: number; hotels: number }; bankrupt: boolean; left: boolean }
export interface Prop { spaceIndex: number; ownerId: string | null; mortgaged: boolean; buildings: number }
export interface Assets { cash: number; properties: number[]; jailCards: string[] }
export interface State {
  id: string;
  phase: 'lobby' | 'awaiting_roll' | 'awaiting_buy_decision' | 'auction' | 'resolving_debt' | 'awaiting_end_turn' | 'finished';
  options: { startingCash: number; freeParkingJackpot: boolean; auctionsEnabled: boolean; maxPlayers: number };
  players: Player[];
  currentPlayerIndex: number;
  properties: Prop[];
  bank: { houses: number; hotels: number };
  consecutiveDoubles: number;
  winnerId: string | null;
  placements: { playerId: string; place: number; points: number }[];
  lastRoll: [number, number] | null;
  debts: { debtorId: string; creditorId: string | null; amount: number; payees: string[] | null; kind: string; inherited: number[] | null }[];
  freeParkingPot: number;
  auction: { kind: 'property' | 'house' | 'hotel'; spaceIndex: number | null; currentBidderId: string; bidderOrder: string[]; passed: string[]; highBid: number; highBidderId: string | null } | null;
  pendingAuctions: number[];
  decks: Record<string, { cardsInDrawPile: number; jailCardHolder: string | null }>;
  trades: { id: string; fromId: string; toId: string; give: Assets; receive: Assets }[];
  eventSeq: number;
}
export interface View { state: State; availableActions: Record<string, string[]>; actionTargets: Record<string, Record<string, number[]>> }
export type Event = { type: string } & Record<string, unknown>;

export const isView = (x: unknown): x is View => typeof x === 'object' && x !== null && 'state' in x && 'availableActions' in x && 'actionTargets' in x;
