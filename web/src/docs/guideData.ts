/** Facts the guide states in tables. Tests keep them in step with the engine's OpenAPI document. */

export interface ErrorInfo {
  code: string;
  status: number;
  meaning: string;
}

/** HTTP status and meaning for every error code. (The statuses mirror src/api/errors.ts: anything not listed there is 422.) */
export const ERRORS: ErrorInfo[] = [
  { code: 'VALIDATION_ERROR', status: 400, meaning: 'The body or query string is malformed or out of range. The message names the field.' },
  { code: 'NOT_FOUND', status: 404, meaning: 'There is no such endpoint: check the method and path.' },
  { code: 'PAYLOAD_TOO_LARGE', status: 413, meaning: 'The request body is too big.' },
  { code: 'UNSUPPORTED_MEDIA_TYPE', status: 415, meaning: 'Send bodies as `application/json`.' },
  { code: 'NOT_REGISTERED', status: 401, meaning: 'No token, or one the engine does not know. Register first.' },
  { code: 'NOT_ADMIN', status: 401, meaning: 'Admin endpoints only: the admin token is missing or expired, or the password was wrong. Not used by players.' },
  { code: 'TOKEN_EXPIRED', status: 401, meaning: 'The token went unused for too long. Register again.' },
  { code: 'PLAYER_NOT_FOUND', status: 401, meaning: 'The player id is not known to the engine.' },
  { code: 'SANDBOX_ONLY', status: 403, meaning: 'The organiser has the engine in sandbox mode. Create the room with "sandbox": true; quick-join is for tournament games.' },
  { code: 'TOURNAMENT_ONLY', status: 403, meaning: 'The organiser has the engine in tournament mode. Leave "sandbox" out, or use quick-join.' },
  { code: 'NAME_BANNED', status: 403, meaning: 'The tournament organiser has banned that name from registering.' },
  { code: 'NOT_IN_GAME', status: 403, meaning: 'You are registered but have not joined this game. (You can still read it.)' },
  { code: 'GAME_NOT_FOUND', status: 404, meaning: 'No game has that id, or it has been cleaned up.' },
  { code: 'UNKNOWN_PLAYER', status: 404, meaning: 'Admin endpoints only: no registered player has that id. Not used by players.' },
  { code: 'TRADE_NOT_FOUND', status: 404, meaning: 'No open trade has that id. It may have been answered, withdrawn or expired.' },
  { code: 'NOT_YOUR_TURN', status: 409, meaning: 'The action belongs to the player whose turn it is, and that is not you.' },
  { code: 'NAME_TAKEN', status: 409, meaning: 'Another player already registered that name (case and spacing are ignored).' },
  { code: 'ALREADY_IN_GAME', status: 409, meaning: 'You are in another unfinished game (GET /me says which). One at a time. Joining the game you are already in is not an error: it is a rejoin.' },
  { code: 'LEAVE_NOT_CONFIRMED', status: 409, meaning: 'The leave confirmation code is wrong, used or older than 60 seconds. Ask again.' },
  { code: 'INVALID_PHASE', status: 422, meaning: 'The game is not in a phase where that action is allowed. Check availableActions.' },
  { code: 'INSUFFICIENT_FUNDS', status: 422, meaning: 'You cannot afford it: a purchase, a fine, a building, or a bid above your cash.' },
  { code: 'INVALID_BID', status: 422, meaning: 'The bid is not a whole number above the current bid.' },
  { code: 'NOT_OWNER', status: 422, meaning: 'You do not own that space.' },
  { code: 'ALREADY_MORTGAGED', status: 422, meaning: 'The property is already mortgaged.' },
  { code: 'NOT_MORTGAGED', status: 422, meaning: 'The property is not mortgaged.' },
  { code: 'HAS_BUILDINGS', status: 422, meaning: 'Buildings stand on the property (or its colour group). Sell them first.' },
  { code: 'NO_BUILDINGS', status: 422, meaning: 'There is nothing to sell on that space.' },
  { code: 'CANNOT_BUILD', status: 422, meaning: 'You cannot build there: not a street, you do not hold the whole set, or a property in the set is mortgaged.' },
  { code: 'NO_BUILDINGS_AVAILABLE', status: 422, meaning: 'The bank has no houses or hotels left.' },
  { code: 'MUST_BUILD_EVENLY', status: 422, meaning: 'Houses must go up evenly across a colour set.' },
  { code: 'MUST_SELL_EVENLY', status: 422, meaning: 'Buildings must come down evenly across a colour set.' },
  { code: 'GAME_FULL', status: 422, meaning: 'Every seat is taken.' },
  { code: 'NOT_ENOUGH_PLAYERS', status: 422, meaning: 'A game needs at least two players.' },
  { code: 'INVALID_TRADE', status: 422, meaning: 'The trade cannot happen as written: someone lacks the cash or the property, or a built-on street is involved. It is checked again when accepted.' },
  { code: 'RATE_LIMITED', status: 429, meaning: 'Too many requests. Wait `Retry-After` seconds.' },
  { code: 'INTERNAL_ERROR', status: 500, meaning: 'A bug in the engine. The game is unchanged. Please report it.' },
  { code: 'NOT_IMPLEMENTED', status: 501, meaning: 'A rule the engine does not support yet.' },
];

export interface ActionRow {
  action: string;
  call: string;
  body: string;
  when: string;
}

/** The names in `availableActions`, and the call that performs each. */
export const ACTIONS: ActionRow[] = [
  { action: 'roll_dice', call: 'POST /games/{id}/actions/roll', body: '—', when: 'Start of your turn. In jail this is the roll for doubles.' },
  { action: 'use_jail_card', call: 'POST /games/{id}/actions/use-jail-card', body: '—', when: 'In jail with a Get Out of Jail Free card.' },
  { action: 'pay_jail_fine', call: 'POST /games/{id}/actions/pay-jail-fine', body: '—', when: 'In jail, to get out for $50.' },
  { action: 'buy_property', call: 'POST /games/{id}/actions/buy-property', body: '—', when: 'You landed on an unowned property you can afford.' },
  { action: 'decline_property', call: 'POST /games/{id}/actions/decline-property', body: '—', when: 'Same moment. Declining sends the property to auction.' },
  { action: 'auction_bid', call: 'POST /games/{id}/actions/auction/bid', body: '{ amount }', when: 'It is your turn to bid.' },
  { action: 'auction_pass', call: 'POST /games/{id}/actions/auction/pass', body: '—', when: 'It is your turn to bid; passing drops you out of this auction.' },
  { action: 'end_turn', call: 'POST /games/{id}/actions/end-turn', body: '—', when: 'After your roll and any purchase, to pass the dice on.' },
  { action: 'pay_debt', call: 'POST /games/{id}/actions/pay-debt', body: '{ unmortgage? }', when: 'You owe money and have enough cash now.' },
  { action: 'declare_bankruptcy', call: 'POST /games/{id}/actions/declare-bankruptcy', body: '—', when: 'You owe money you cannot raise.' },
  { action: 'mortgage_property', call: 'POST /games/{id}/actions/mortgage', body: '{ spaceIndex }', when: 'Any time. `actionTargets.mortgage_property` lists the spaces.' },
  { action: 'unmortgage_property', call: 'POST /games/{id}/actions/unmortgage', body: '{ spaceIndex }', when: 'Any time you have the cash. `actionTargets.unmortgage_property` lists the spaces.' },
  { action: 'build', call: 'POST /games/{id}/actions/build', body: '{ spaceIndex }', when: 'You hold a whole set. `actionTargets.build` lists where the even-building rule allows a house.' },
  { action: 'sell_building', call: 'POST /games/{id}/actions/sell-building', body: '{ spaceIndex }', when: 'Any time. `actionTargets.sell_building` lists the spaces.' },
  { action: 'propose_trade', call: 'POST /games/{id}/trades', body: '{ toPlayerId, give, receive, unmortgage? }', when: 'Any time during a game.' },
  { action: 'accept_trade', call: 'POST /games/{id}/trades/{tradeId}/accept', body: '{ unmortgage? }', when: 'A trade was offered to you.' },
  { action: 'reject_trade', call: 'POST /games/{id}/trades/{tradeId}/reject', body: '—', when: 'A trade was offered to you.' },
  { action: 'cancel_trade', call: 'POST /games/{id}/trades/{tradeId}/cancel', body: '—', when: 'You proposed a trade that is still open.' },
  { action: 'leave_game', call: 'POST /games/{id}/leave, then /leave/confirm', body: '{ confirmationCode }', when: 'Any time. A two-step forfeit; see the endpoint.' },
];

export interface PhaseRow {
  phase: string;
  who: string;
  what: string;
}

export const PHASES: PhaseRow[] = [
  { phase: 'lobby', who: 'everyone', what: 'The room is filling. It starts itself: 30 seconds after the second player joins (each new joiner restarts that wait), or at once when it is full. `state.startsAt` says when.' },
  { phase: 'awaiting_roll', who: 'the current player', what: '`roll_dice`. In jail also `use_jail_card` and `pay_jail_fine`.' },
  { phase: 'awaiting_buy_decision', who: 'the current player', what: '`buy_property` or `decline_property` for the space they landed on.' },
  { phase: 'auction', who: 'the bidder whose turn it is (`state.auction.currentBidderId`)', what: '`auction_bid` or `auction_pass`. Bidders go round in turn.' },
  { phase: 'resolving_debt', who: 'each debtor (`state.debts`)', what: '`pay_debt` once they can afford it, or raise cash first (sell buildings, mortgage), or `declare_bankruptcy`.' },
  { phase: 'awaiting_end_turn', who: 'the current player', what: '`end_turn`. Doubles earn another roll instead (the phase goes back to `awaiting_roll`).' },
  { phase: 'finished', who: 'nobody', what: 'The game is over: `state.winnerId` and `state.placements` say how it ended.' },
];
