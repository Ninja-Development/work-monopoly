/** Money is always an integer. Never use floats. */
export type Money = number;

export type PlayerId = string;
export type GameId = string;

export type GamePhase =
  | 'lobby' // players joining, game not started
  | 'awaiting_roll'
  | 'awaiting_buy_decision'
  | 'auction'
  | 'resolving_debt'
  | 'awaiting_end_turn'
  | 'finished';

export interface Player {
  id: PlayerId;
  name: string;
  token: string;
  cash: Money;
  position: number;
  inJail: boolean;
  jailTurns: number;
  getOutOfJailCards: number;
  /**
   * Buildings won at auction when the bank was short. They are placed with the normal `build`
   * action, using the credit instead of paying the building cost.
   */
  buildingCredits: { houses: number; hotels: number };
  bankrupt: boolean;
  /** True if the player left the game (a forfeit) rather than going bankrupt. They are out either way. */
  left: boolean;
  /** Timeouts in a row (the engine had to act for them). Reset when they act themselves. See `forfeitAfterTimeouts`. */
  missedTurns: number;
  /** One of the engine's built-in bots, seated in a sandbox room. Always false for a registered player. */
  bot: boolean;
}

/** Where one player finished, and what it earns on the leaderboard. */
export interface Placement {
  playerId: PlayerId;
  name: string;
  /** 1 = winner. The last place is the number of players. */
  place: number;
  /** 4 / 3 / 2 for 1st / 2nd / 3rd; 0 for last place, however many players there were. */
  points: number;
}

export interface PropertyState {
  spaceIndex: number;
  ownerId: PlayerId | null;
  mortgaged: boolean;
  /** 0-4 houses, 5 = hotel */
  buildings: number;
}

export interface GameOptions {
  startingCash: Money;
  freeParkingJackpot: boolean;
  auctionsEnabled: boolean;
  /** Most players a room takes. The game starts at once when this many have joined. */
  maxPlayers: number;
  /** How long the room waits after a player joins (once it has the minimum) before it starts. 0 = start as soon as the minimum is reached. */
  startCountdownSeconds: number;
  /** Rooms start themselves. When false, a seated player starts the game with `start_game` (used by tests and private tables). */
  autoStart: boolean;
  /** How long a bidder has to bid or pass before they are passed automatically. 0 = no limit. */
  auctionTurnSeconds: number;
  /** How long the player whose move it is has to roll, decide on a purchase or end their turn before the engine does it for them. 0 = no limit. */
  turnSeconds: number;
  /** How long a player in debt has to settle it (selling and mortgaging takes longer) before they are declared bankrupt. 0 = no limit. */
  debtSeconds: number;
  /** A player the engine has had to act for this many times in a row is removed from the game, as if they had left. 0 = never. */
  forfeitAfterTimeouts: number;
  /** How long a trade proposal stays open before it lapses. 0 = until answered or withdrawn. */
  tradeSeconds: number;
  /** Players roll two dice at the start and the highest total moves first (official rules). When false, the first player to join goes first. */
  rollOffForFirstTurn: boolean;
  /**
   * A practice room: it is for testing a client against bots, not a tournament game. Its results are
   * tagged and kept off the main leaderboard, and it is not offered by quick-join or the room list.
   * Without it the game is a real (tournament) game.
   */
  sandbox: boolean;
  /** How many seats the engine fills with bots. Only a sandbox room has any (0 otherwise). */
  bots: number;
  /** Pause before a built-in bot acts, in milliseconds, so a game can be followed. 0 = as fast as the server can. Only meaningful in a sandbox room. */
  botDelayMs: number;
}

export interface GameState {
  id: GameId;
  phase: GamePhase;
  options: GameOptions;
  players: Player[];
  currentPlayerIndex: number;
  properties: PropertyState[];
  bank: { houses: number; hotels: number };
  consecutiveDoubles: number;
  winnerId: PlayerId | null;
  /** Who went out, first to last (bankrupt, left or timed out). Decides the final places. */
  eliminated: PlayerId[];
  /** Final places, 1st to last, with leaderboard points. Empty until the game is finished. */
  placements: Placement[];
  /** Last dice roll; needed for utility rent. */
  lastRoll: [number, number] | null;
  /** True when the current player earned another roll by rolling doubles. */
  extraRoll: boolean;
  /**
   * Outstanding debts; the phase is 'resolving_debt' while there are any. Usually one, but several
   * players can owe money at once (the birthday card, or a bankruptcy that leaves the creditor
   * with mortgage interest to settle). Each debtor acts on their own debt.
   */
  debts: Debt[];
  /** Free Parking jackpot (only used when freeParkingJackpot is on). */
  freeParkingPot: Money;
  /** Set while phase is 'auction'. */
  auction: Auction | null;
  /** Properties still to be auctioned one after another (after a bankruptcy to the bank). */
  pendingAuctions: number[];
  /**
   * While in the lobby with enough players: the time (epoch milliseconds) the game starts unless
   * another player joins first. null while waiting for players.
   */
  startsAt: number | null;
  /**
   * Sequence number of the last event recorded for this game (see the event feed). Managed by the
   * service, not the engine's rules: it only ever counts up.
   */
  eventSeq: number;
  /** Who the game is waiting on, and until when (epoch ms). Stamped by the service, like `startsAt`; null when there is no clock running. */
  turnClock: TurnClock | null;
  decks: Record<DeckName, DeckState>;
  /** Proposals waiting for a response. */
  trades: Trade[];
  /** Counter used to give each proposal an id. */
  nextTradeId: number;
}

/** What one side of a trade hands over. */
export interface TradeAssets {
  cash: Money;
  /** Space indices of streets, railroads and utilities. */
  properties: number[];
  /** Which decks' Get Out of Jail Free cards. */
  jailCards: DeckName[];
}

export interface Trade {
  id: string;
  fromId: PlayerId;
  toId: PlayerId;
  /** What the proposer hands to the recipient. */
  give: TradeAssets;
  /** What the proposer asks for from the recipient. */
  receive: TradeAssets;
  /**
   * Mortgaged properties in `receive` that the proposer will lift on the spot (paying the mortgage
   * value plus 10%) rather than keeping them mortgaged and paying 10% interest.
   */
  unmortgage: number[];
  /** When the proposal lapses (epoch ms), stamped by the service like the other deadlines. null = it never does. */
  expiresAt: number | null;
}

export type DeckName = 'chance' | 'community_chest';

export interface DeckState {
  /** Card ids, top first. Drawn cards go to the bottom, except a held Get Out of Jail Free. */
  drawPile: string[];
  /** Who holds this deck's Get Out of Jail Free card, if anyone. */
  jailCardHolder: PlayerId | null;
}

export interface Auction {
  /** What is being sold: a property, or a scarce house or hotel the bank can't supply to everyone. */
  kind: 'property' | 'house' | 'hotel';
  /** The property (kind 'property'), or null for a building auction. */
  spaceIndex: number | null;
  /** Phase to return to afterwards, for building auctions (they can start in any phase). */
  resumePhase: GamePhase | null;
  /** Fixed bidding order: starts left of the player whose turn it is, ending with them. */
  bidderOrder: PlayerId[];
  /** Players who have dropped out; they can't re-enter. */
  passed: PlayerId[];
  /** Whose turn it is to bid or pass. */
  currentBidderId: PlayerId;
  /**
   * When the current bidder is passed automatically (epoch milliseconds), or null if there is no
   * limit. The engine has no clock: the service sets this each time the turn passes to a new bidder.
   */
  turnEndsAt: number | null;
  /** 0 when nobody has bid yet. */
  highBid: Money;
  highBidderId: PlayerId | null;
}

/** The player the game is waiting on, in a phase that has a time limit (everything except lobby, auction and finished). */
export interface TurnClock {
  playerId: PlayerId;
  phase: GamePhase;
  endsAt: number;
}

export interface Debt {
  debtorId: PlayerId;
  /** null = the bank */
  creditorId: PlayerId | null;
  amount: Money;
  reason: string;
  /**
   * When set, `amount` is the total and is split equally among these players (a card that says
   * "pay each player"). `creditorId` is null in that case.
   */
  payees: PlayerId[] | null;
  /** What to resume once the debt is paid. */
  kind: DebtKind;
  /** The space that caused the debt (rent / tax), if any. */
  spaceIndex: number | null;
  /**
   * For 'inherited_mortgages': the mortgaged properties just received. `amount` is the 10% interest
   * on all of them; the debtor may instead lift some mortgages outright when paying.
   */
  inherited: number[] | null;
}

/** 'other' payments (purchases, auction wins) are checked up front and never become debts. */
export type DebtKind = 'rent' | 'tax' | 'jail_fine' | 'card' | 'collect_each' | 'inherited_mortgages' | 'other';

// ---- Actions (client -> engine) ----

export type Action =
  | { type: 'start_game' }
  | { type: 'roll_dice' }
  | { type: 'buy_property' }
  | { type: 'decline_property' }
  | { type: 'mortgage_property'; spaceIndex: number }
  | { type: 'unmortgage_property'; spaceIndex: number }
  | { type: 'build'; spaceIndex: number }
  | { type: 'sell_building'; spaceIndex: number }
  | { type: 'auction_bid'; amount: Money }
  | { type: 'auction_pass' }
  | { type: 'pay_jail_fine' }
  | { type: 'use_jail_card' }
  | {
      type: 'propose_trade';
      toPlayerId: PlayerId;
      give: TradeAssets;
      receive: TradeAssets;
      /** Mortgaged properties in `receive` the proposer will lift immediately. */
      unmortgage?: number[];
    }
  | {
      type: 'accept_trade';
      tradeId: string;
      /** Mortgaged properties in the offer's `give` that the recipient will lift immediately. */
      unmortgage?: number[];
    }
  | { type: 'reject_trade'; tradeId: string }
  /** The proposer withdraws their own proposal. */
  | { type: 'cancel_trade'; tradeId: string }
  | {
      type: 'pay_debt';
      /** For inherited mortgages: which to lift outright (paying value + 10%) instead of just the 10% interest. */
      unmortgage?: number[];
    }
  | { type: 'declare_bankruptcy' }
  | { type: 'end_turn' }
  /** Forfeit and leave: removed from a lobby, or out of a started game with everything handed over. */
  | { type: 'leave_game' };

export type ActionType = Action['type'];

// ---- Events (engine -> client) ----

export type GameEvent =
  | { type: 'game_started' }
  /** One entry per round of the roll-off; a tie sends only the tied players into the next round. */
  | { type: 'turn_order_decided'; rounds: { playerId: PlayerId; dice: [number, number] }[][]; firstPlayerId: PlayerId }
  | { type: 'dice_rolled'; playerId: PlayerId; dice: [number, number]; isDouble: boolean }
  | { type: 'player_moved'; playerId: PlayerId; from: number; to: number }
  | { type: 'passed_go'; playerId: PlayerId; amount: Money }
  | { type: 'property_bought'; playerId: PlayerId; spaceIndex: number; price: Money }
  | { type: 'property_declined'; playerId: PlayerId; spaceIndex: number }
  | { type: 'rent_paid'; fromId: PlayerId; toId: PlayerId; spaceIndex: number; amount: Money }
  | { type: 'tax_paid'; playerId: PlayerId; spaceIndex: number; amount: Money }
  | { type: 'free_parking_collected'; playerId: PlayerId; amount: Money }
  | { type: 'sent_to_jail'; playerId: PlayerId; reason: 'go_to_jail_space' | 'three_doubles' | 'card' }
  | { type: 'card_drawn'; playerId: PlayerId; deck: DeckName; cardId: string; text: string }
  /** Dice thrown for a "pay 10 times the roll" utility card. Not the turn's roll. */
  | { type: 'card_dice_rolled'; playerId: PlayerId; dice: [number, number] }
  | { type: 'cash_received'; playerId: PlayerId; amount: Money; fromId: PlayerId | null; reason: string }
  | { type: 'cash_paid'; playerId: PlayerId; amount: Money; toIds: PlayerId[]; reason: string }
  | { type: 'jail_card_received'; playerId: PlayerId; deck: DeckName }
  | { type: 'jail_card_returned'; playerId: PlayerId; deck: DeckName }
  | { type: 'left_jail'; playerId: PlayerId; method: 'doubles' | 'fine' | 'card' | 'forced_fine' }
  | { type: 'auction_started'; spaceIndex: number; firstBidderId: PlayerId }
  | { type: 'building_auction_started'; kind: 'house' | 'hotel'; firstBidderId: PlayerId; bidders: PlayerId[] }
  | { type: 'building_auction_won'; playerId: PlayerId; kind: 'house' | 'hotel'; amount: Money }
  | { type: 'building_auction_unsold'; kind: 'house' | 'hotel' }
  | { type: 'auction_bid'; playerId: PlayerId; amount: Money }
  | { type: 'auction_passed'; playerId: PlayerId }
  /** It is this player's turn to bid; they have until `turnEndsAt` (null = no limit) before they are passed. */
  | { type: 'auction_turn_started'; playerId: PlayerId; turnEndsAt: number | null }
  /** The bidder ran out of time and was passed automatically (an `auction_passed` event follows). */
  | { type: 'auction_turn_timed_out'; playerId: PlayerId }
  /** The game is waiting on this player until `endsAt`; after that the engine acts for them. */
  | { type: 'turn_timer_started'; playerId: PlayerId; phase: GamePhase; endsAt: number }
  /** The player ran out of time and the engine took `action` for them (its own events follow). */
  | { type: 'turn_timed_out'; playerId: PlayerId; action: ActionType }
  /** The player missed too many turns in a row and is being removed (a `player_left` event follows). */
  | { type: 'player_forfeited_for_inactivity'; playerId: PlayerId; timeouts: number }
  | { type: 'player_joined'; playerId: PlayerId; name: string }
  /** A room's start time changed: set when it has enough players, null when it is back to waiting. */
  | { type: 'countdown_changed'; startsAt: number | null }
  /** The high bidder left, so their bid no longer stands and bidding reopens from zero. */
  | { type: 'auction_bid_withdrawn'; playerId: PlayerId; amount: Money }
  | {
      type: 'player_left';
      playerId: PlayerId;
      /** Who received the leaver's assets: a creditor they owed, or null for the bank. */
      creditorId: PlayerId | null;
      propertiesTransferred: number[];
      cashTransferred: Money;
    }
  | { type: 'auction_won'; playerId: PlayerId; spaceIndex: number; amount: Money }
  | { type: 'auction_unsold'; spaceIndex: number }
  | { type: 'property_mortgaged'; playerId: PlayerId; spaceIndex: number; amount: Money }
  | { type: 'property_unmortgaged'; playerId: PlayerId; spaceIndex: number; cost: Money }
  /** `buildings` is the new level: 1-4 houses, 5 = hotel. */
  | { type: 'building_built'; playerId: PlayerId; spaceIndex: number; buildings: number; cost: Money }
  | { type: 'building_sold'; playerId: PlayerId; spaceIndex: number; buildings: number; refund: Money }
  | { type: 'fine_paid'; playerId: PlayerId; amount: Money }
  | { type: 'debt_incurred'; debtorId: PlayerId; creditorId: PlayerId | null; amount: Money; reason: string }
  | {
      type: 'player_bankrupt';
      playerId: PlayerId;
      /** null = the bank */
      creditorId: PlayerId | null;
      propertiesTransferred: number[];
      cashTransferred: Money;
    }
  | { type: 'game_over'; winnerId: PlayerId; placements: Placement[] }
  | { type: 'trade_proposed'; trade: Trade }
  | { type: 'trade_accepted'; trade: Trade }
  | { type: 'trade_rejected'; tradeId: string; byPlayerId: PlayerId }
  | { type: 'trade_cancelled'; tradeId: string; reason: 'withdrawn' | 'no_longer_valid' | 'expired' }
  | { type: 'turn_ended'; playerId: PlayerId }
  /** The organiser reset the game: same players, fresh board, and a new `game_started` follows. */
  | { type: 'game_restarted' }
  /** The organiser ended the game without a result. Nobody is scored. */
  | { type: 'game_aborted' };

export interface ActionResult {
  state: GameState;
  events: GameEvent[];
}
