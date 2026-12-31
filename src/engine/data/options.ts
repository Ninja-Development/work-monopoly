import type { GameOptions } from '../types.js';

/** Rules data lives in data files, not in logic. House rules are overridable. */
export const DEFAULT_OPTIONS: GameOptions = {
  startingCash: 1500,
  freeParkingJackpot: false,
  auctionsEnabled: true,
  maxPlayers: 4,
  startCountdownSeconds: 30,
  autoStart: true,
  auctionTurnSeconds: 30,
  turnSeconds: 60,
  debtSeconds: 120,
  // About two idle turns: one idle turn is already two or three timeouts (roll, purchase, end of turn)
  forfeitAfterTimeouts: 6,
  tradeSeconds: 120,
  rollOffForFirstTurn: true,
  sandbox: false,
  bots: 0,
  botDelayMs: 250,
};

export const BANK_SUPPLY = { houses: 32, hotels: 12 } as const;
export const BOARD_SIZE = 40;
export const MIN_PLAYERS = 2;
/** The most any room may be configured for. The default is 4 (see DEFAULT_OPTIONS). */
export const MAX_PLAYERS = 8;
export const GO_SALARY = 200;
export const JAIL_POSITION = 10;
export const JAIL_FINE = 50;
export const MAX_JAIL_TURNS = 3;
/** How many trade offers one player may have waiting for an answer. */
export const MAX_OPEN_TRADES = 10;
export const DOUBLES_TO_JAIL = 3;
/** Interest added to the mortgage value when a mortgage is lifted. */
export const UNMORTGAGE_INTEREST_PERCENT = 10;
/** Rent by number of railroads owned (index = count - 1). */
export const RAILROAD_RENTS = [25, 50, 100, 200] as const;
/** Utility rent multiplier of dice total by number of utilities owned. */
export const UTILITY_MULTIPLIERS = [4, 10] as const;
