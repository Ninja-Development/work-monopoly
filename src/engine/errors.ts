export type EngineErrorCode =
  | 'GAME_NOT_FOUND'
  | 'PLAYER_NOT_FOUND'
  | 'NOT_YOUR_TURN'
  | 'INVALID_PHASE'
  | 'INSUFFICIENT_FUNDS'
  | 'INVALID_BID'
  | 'NOT_OWNER'
  | 'ALREADY_MORTGAGED'
  | 'NOT_MORTGAGED'
  | 'HAS_BUILDINGS'
  | 'NO_BUILDINGS'
  | 'CANNOT_BUILD'
  | 'NO_BUILDINGS_AVAILABLE'
  | 'MUST_BUILD_EVENLY'
  | 'MUST_SELL_EVENLY'
  | 'GAME_FULL'
  | 'NOT_ENOUGH_PLAYERS'
  | 'INVALID_TRADE'
  | 'TRADE_NOT_FOUND'
  | 'NOT_REGISTERED'
  | 'TOKEN_EXPIRED'
  | 'RATE_LIMITED'
  | 'NAME_TAKEN'
  | 'ALREADY_IN_GAME'
  | 'NOT_IN_GAME'
  | 'LEAVE_NOT_CONFIRMED'
  | 'NAME_BANNED'
  | 'NOT_ADMIN'
  | 'UNKNOWN_PLAYER'
  | 'SANDBOX_ONLY'
  | 'TOURNAMENT_ONLY'
  | 'NOT_IMPLEMENTED';

/** Machine-readable code plus human-readable message. */
export class EngineError extends Error {
  readonly code: EngineErrorCode;

  constructor(code: EngineErrorCode, message: string) {
    // These are expected rule rejections, not bugs, and the engine probes many illegal moves
    // when working out available actions. Skipping the stack capture keeps that fast.
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 0;
    super(message);
    Error.stackTraceLimit = limit;
    this.code = code;
    this.name = 'EngineError';
  }
}
