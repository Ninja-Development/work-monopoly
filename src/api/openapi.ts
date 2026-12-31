import { API_ERROR_CODES } from './errors.js';
import { z } from 'zod';
import type { ActionType, EngineErrorCode, GamePhase } from '../engine/index.js';
import { eventComponents } from './eventSchemas.js';
import { adminClearBody, adminGameModeBody, adminLoginBody, adminRemovePlayerBody, adminUnbanBody, leaderboardQuery, bidBody, confirmLeaveBody, createBody, eventsQuery, streamQuery, joinBody, liftBody, registerBody, spaceBody, tradeBody } from './schemas.js';

/*
 * The OpenAPI document is built from the same Zod schemas the handlers validate with, so request
 * bodies cannot drift. Paths are checked against the registered Fastify routes by a test
 * (tests/api/openapi.test.ts), and the enum lists below are checked against the engine's types at
 * compile time, so adding an action, phase, error code or event without listing it fails the build.
 */

type Json = Record<string, unknown>;

/** Fails to compile if `listed` misses a member of `T`. */
type Exhaustive<T extends string, L extends readonly T[]> = Exclude<T, L[number]> extends never ? L : never;

const ACTION_TYPES = [
  'start_game', 'roll_dice', 'buy_property', 'decline_property', 'mortgage_property', 'unmortgage_property', 'build',
  'sell_building', 'auction_bid', 'auction_pass', 'pay_jail_fine', 'use_jail_card', 'propose_trade', 'accept_trade',
  'reject_trade', 'cancel_trade', 'pay_debt', 'declare_bankruptcy', 'end_turn', 'leave_game',
] as const satisfies readonly ActionType[];
const _actions: Exhaustive<ActionType, typeof ACTION_TYPES> = ACTION_TYPES;

const PHASES = [
  'lobby', 'awaiting_roll', 'awaiting_buy_decision', 'auction', 'resolving_debt', 'awaiting_end_turn', 'finished',
] as const satisfies readonly GamePhase[];
const _phases: Exhaustive<GamePhase, typeof PHASES> = PHASES;

const ERROR_CODES = [
  'GAME_NOT_FOUND', 'PLAYER_NOT_FOUND', 'NOT_YOUR_TURN', 'INVALID_PHASE', 'INSUFFICIENT_FUNDS', 'INVALID_BID', 'NOT_OWNER',
  'ALREADY_MORTGAGED', 'NOT_MORTGAGED', 'HAS_BUILDINGS', 'NO_BUILDINGS', 'CANNOT_BUILD', 'NO_BUILDINGS_AVAILABLE',
  'MUST_BUILD_EVENLY', 'MUST_SELL_EVENLY', 'GAME_FULL', 'NOT_ENOUGH_PLAYERS', 'INVALID_TRADE', 'TRADE_NOT_FOUND',
  'NOT_REGISTERED', 'TOKEN_EXPIRED', 'RATE_LIMITED', 'NAME_TAKEN', 'ALREADY_IN_GAME', 'NOT_IN_GAME', 'LEAVE_NOT_CONFIRMED', 'NAME_BANNED', 'NOT_ADMIN', 'UNKNOWN_PLAYER', 'SANDBOX_ONLY', 'TOURNAMENT_ONLY', 'NOT_IMPLEMENTED',
] as const satisfies readonly EngineErrorCode[];
const _errors: Exhaustive<EngineErrorCode, typeof ERROR_CODES> = ERROR_CODES;

void [_actions, _phases, _errors];

/** Request bodies come straight from the Zod schemas the handlers use. */
function bodySchema(schema: z.ZodType): Json {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Json;
  return rest;
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const str = { type: 'string' };
const int = { type: 'integer' };
const nullable = (schema: Json) => ({ oneOf: [schema, { type: 'null' }] });

const components: Record<string, Json> = {
  Error: {
    type: 'object',
    required: ['error'],
    properties: {
      error: {
        type: 'object',
        required: ['code', 'message'],
        properties: {
          code: { type: 'string', description: 'Machine-readable. Engine rejections use the listed codes; VALIDATION_ERROR (400), NOT_FOUND (404), PAYLOAD_TOO_LARGE (413), UNSUPPORTED_MEDIA_TYPE (415) and INTERNAL_ERROR (500) come from the API layer.', examples: ['NOT_YOUR_TURN'], enum: [...ERROR_CODES, ...API_ERROR_CODES] },
          message: { type: 'string', description: 'Human-readable explanation.' },
        },
      },
    },
  },
  Player: {
    type: 'object',
    required: ['id', 'name', 'token', 'cash', 'position', 'inJail', 'jailTurns', 'getOutOfJailCards', 'buildingCredits', 'bankrupt', 'left', 'missedTurns', 'bot'],
    properties: {
      id: str, name: str, token: { ...str, description: 'The piece the player chose (for example "dog").' },
      cash: { ...int, description: 'Whole dollars.' }, position: { ...int, minimum: 0, maximum: 39 },
      inJail: { type: 'boolean' }, jailTurns: int, getOutOfJailCards: int,
      buildingCredits: {
        type: 'object', required: ['houses', 'hotels'], properties: { houses: int, hotels: int },
        description: 'Buildings won in a shortage auction and not yet placed. `build` spends a credit instead of cash.',
      },
      bot: { type: 'boolean', description: 'One of the engine\'s built-in bots (sandbox rooms only). The engine plays for it; there is nothing to send on its behalf.' },
      bankrupt: { type: 'boolean', description: 'Out of the game (true as well if the player left).' },
      missedTurns: { ...int, description: 'Timeouts in a row (see the `forfeitAfterTimeouts` option). Reset when the player acts.' },
      left: { type: 'boolean', description: 'The player left the game (a forfeit) rather than going bankrupt.' },
    },
  },
  EventRecord: {
    type: 'object',
    required: ['seq', 'at', 'event'],
    properties: { seq: { ...int, description: 'Counts 1, 2, 3 ... within the game; never repeats.' }, at: { ...int, description: 'When it happened (epoch milliseconds).' }, event: ref('Event') },
  },
  EventFeed: {
    type: 'object',
    required: ['events', 'lastSeq'],
    properties: { events: { type: 'array', items: ref('EventRecord') }, lastSeq: { ...int, description: 'Pass as `after` on the next request. Equals the last event returned, or the latest sequence number if there were none.' } },
  },
  Property: {
    type: 'object',
    required: ['spaceIndex', 'ownerId', 'mortgaged', 'buildings'],
    properties: {
      spaceIndex: { ...int, minimum: 0, maximum: 39 }, ownerId: nullable(str), mortgaged: { type: 'boolean' },
      buildings: { ...int, minimum: 0, maximum: 5, description: '0-4 houses, 5 = hotel.' },
    },
  },
  TradeAssets: {
    type: 'object',
    required: ['cash', 'properties', 'jailCards'],
    properties: { cash: int, properties: { type: 'array', items: int }, jailCards: { type: 'array', items: { enum: ['chance', 'community_chest'] } } },
  },
  Trade: {
    type: 'object',
    required: ['id', 'fromId', 'toId', 'give', 'receive', 'unmortgage', 'expiresAt'],
    properties: {
      id: str, fromId: str, toId: str,
      give: { ...ref('TradeAssets'), description: 'What the proposer hands over.' },
      receive: { ...ref('TradeAssets'), description: 'What the proposer asks for.' },
      unmortgage: { type: 'array', items: int, description: 'Mortgaged properties in `receive` the proposer lifts on receipt.' },
      expiresAt: { ...nullable(int), description: 'When the proposal lapses (epoch milliseconds) and is withdrawn with a `trade_cancelled` event (reason `expired`). null = never.' },
    },
  },
  Debt: {
    type: 'object',
    required: ['debtorId', 'creditorId', 'amount', 'reason', 'payees', 'kind', 'spaceIndex', 'inherited'],
    properties: {
      debtorId: str, creditorId: { ...nullable(str), description: 'null = the bank.' }, amount: int, reason: str,
      payees: { ...nullable({ type: 'array', items: str }), description: 'Set when the amount is split between several players.' },
      kind: { enum: ['rent', 'tax', 'jail_fine', 'card', 'collect_each', 'inherited_mortgages', 'other'] },
      spaceIndex: nullable(int), inherited: nullable({ type: 'array', items: int }),
    },
  },
  Auction: {
    type: 'object',
    required: ['kind', 'spaceIndex', 'bidderOrder', 'passed', 'currentBidderId', 'turnEndsAt', 'highBid', 'highBidderId'],
    properties: {
      kind: { enum: ['property', 'house', 'hotel'] }, spaceIndex: nullable(int), resumePhase: nullable({ enum: [...PHASES] }),
      turnEndsAt: { ...nullable(int), description: 'When the current bidder is passed automatically (epoch milliseconds). null = no limit.' },
      bidderOrder: { type: 'array', items: str }, passed: { type: 'array', items: str }, currentBidderId: str,
      highBid: { ...int, description: '0 when nobody has bid.' }, highBidderId: nullable(str),
    },
  },
  GameState: {
    type: 'object',
    description: 'The full public game state. Card deck order is hidden: only each deck\'s size and Get Out of Jail Free holder are shown.',
    required: ['id', 'phase', 'options', 'players', 'currentPlayerIndex', 'properties', 'bank', 'debts', 'trades', 'decks'],
    properties: {
      id: str, phase: { enum: [...PHASES] },
      options: {
        type: 'object', required: ['startingCash', 'freeParkingJackpot', 'auctionsEnabled', 'maxPlayers', 'startCountdownSeconds', 'autoStart', 'auctionTurnSeconds', 'turnSeconds', 'debtSeconds', 'forfeitAfterTimeouts', 'tradeSeconds', 'rollOffForFirstTurn', 'sandbox', 'bots', 'botDelayMs'],
        properties: {
          sandbox: { type: 'boolean', description: 'A practice room for testing a client against bots. False (the default) means a real, tournament game. Sandbox results are tagged and stay off the main leaderboard (see `scope` on GET /leaderboard). A sandbox room is listed and watchable like any other, but quick-join never matches a stranger into it. The bots sit down (as players with `bot: true`) when the first person joins, and play on their own with a pause of `botDelayMs` before each action; the room is ended if every person leaves.' },
          botDelayMs: { ...int, description: 'How long a built-in bot pauses before each action, in milliseconds (default 250), so a game can be watched or tested at a steady pace. 0 = as fast as the server can.' },
          bots: { ...int, description: 'Seats the engine fills with bots: 0 unless `sandbox`, then 1 to maxPlayers - 1 (default: every seat but the creator\'s).' },
          rollOffForFirstTurn: { type: 'boolean', description: 'Everyone rolls at the start and the highest total goes first (a `turn_order_decided` event reports it). When false the first player to join goes first.' },
          auctionTurnSeconds: { ...int, description: 'How long a bidder has to bid or pass before being passed automatically. 0 = no limit.' },
          turnSeconds: { ...int, description: 'How long the player on the move has to roll, decide on a purchase or end their turn before the engine does it for them (roll, decline the purchase, end the turn). 0 = no limit.' },
          tradeSeconds: { ...int, description: 'How long a trade proposal stays open before it lapses. 0 = until answered or withdrawn.' },
          forfeitAfterTimeouts: { ...int, description: 'A player the engine has had to act for (a turn or auction timeout) this many times in a row is removed as if they had left: assets to the bank, properties auctioned. Acting themselves resets the count. 0 = never.' },
          debtSeconds: { ...int, description: 'How long a player in debt has to settle it before they are declared bankrupt. 0 = no limit.' },
          startingCash: int, freeParkingJackpot: { type: 'boolean' }, auctionsEnabled: { type: 'boolean' },
          maxPlayers: { ...int, description: 'Seats in the room (2 to 4 over the API).' },
          startCountdownSeconds: { ...int, description: 'Wait after a player joins before the room starts.' },
          autoStart: { type: 'boolean', description: 'Rooms start themselves.' },
        },
      },
      players: { type: 'array', items: ref('Player') }, currentPlayerIndex: { ...int, description: 'Index into `players` of the player whose turn it is.' },
      properties: { type: 'array', items: ref('Property') },
      bank: { type: 'object', required: ['houses', 'hotels'], properties: { houses: int, hotels: int } },
      consecutiveDoubles: int, winnerId: nullable(str),
      eliminated: { type: 'array', items: str, description: 'Players who are out (bankrupt, left or timed out), first to last. Decides the final places.' },
      placements: { type: 'array', items: ref('Placement'), description: 'Final places, 1st to last, with leaderboard points. Empty until the game is finished.' },
      lastRoll: nullable({ type: 'array', items: int, minItems: 2, maxItems: 2 }), extraRoll: { type: 'boolean' },
      debts: { type: 'array', items: ref('Debt'), description: 'Outstanding debts; the phase is `resolving_debt` while any exist. Each debtor acts on their own.' },
      freeParkingPot: int, auction: nullable(ref('Auction')), pendingAuctions: { type: 'array', items: int },
      decks: {
        type: 'object',
        additionalProperties: {
          type: 'object', required: ['cardsInDrawPile', 'jailCardHolder'],
          properties: { cardsInDrawPile: int, jailCardHolder: nullable(str) },
        },
      },
      eventSeq: { ...int, description: 'The sequence number of the latest event in this game\'s feed. Start reading the feed after this to see only what happens next.' },
      turnClock: { ...nullable({ type: 'object', required: ['playerId', 'phase', 'endsAt'], properties: { playerId: str, phase: { enum: [...PHASES] }, endsAt: int } }), description: 'Who the game is waiting on (the player to roll, decide on a purchase or end their turn, or a player in debt) and when the engine acts for them (epoch milliseconds). null when no limit applies, including during auctions, which have their own `auction.turnEndsAt`.' },
      startsAt: { ...nullable(int), description: 'While in the lobby with at least 2 players: when the game starts (epoch milliseconds) unless another player joins first. null while waiting for a second player.' },
      trades: { type: 'array', items: ref('Trade') }, nextTradeId: int,
    },
  },
  GameView: {
    type: 'object',
    required: ['state', 'availableActions', 'actionTargets'],
    properties: {
      state: ref('GameState'),
      availableActions: {
        type: 'object',
        description: 'Per player id: the actions that player may legally take right now.',
        additionalProperties: { type: 'array', items: { enum: [...ACTION_TYPES] } },
      },
      actionTargets: {
        type: 'object',
        description: 'Per player id: for mortgage_property, unmortgage_property, build and sell_building, the space indices each can be applied to.',
        additionalProperties: { type: 'object', additionalProperties: { type: 'array', items: int } },
      },
    },
  },
  GamePhase: { enum: [...PHASES], description: 'Where the game is. The actions available follow from it.' },
  ActionType: { enum: [...ACTION_TYPES], description: 'Every action a player can take.' },
  ...eventComponents(),
  ActionResult: {
    allOf: [
      ref('GameView'),
      { type: 'object', required: ['events'], properties: { events: { type: 'array', items: ref('Event') } } },
    ],
  },
  Placement: {
    type: 'object',
    description: 'Where one player finished a game and what that earns on the leaderboard.',
    required: ['playerId', 'name', 'place', 'points'],
    properties: {
      playerId: str, name: str,
      place: { ...int, minimum: 1, description: '1 = winner. The last place equals the number of players.' },
      points: { ...int, description: '4, 3 and 2 for 1st, 2nd and 3rd. Last place always earns 0, however many players there were: 2nd of 2 is last.' },
    },
  },
  LeaderboardEntry: {
    type: 'object',
    required: ['rank', 'playerId', 'name', 'points', 'games', 'wins'],
    properties: {
      rank: { ...int, minimum: 1, description: '1 = top. Players level on points, wins and games share a rank (1, 1, 3).' },
      playerId: { ...str, format: 'uuid', description: 'The player\'s registered id. Each player appears once.' },
      name: str,
      points: { ...int, description: 'Total over all finished games.' },
      games: { ...int, description: 'Finished games played.' },
      wins: { ...int, description: 'Games finished in 1st place.' },
    },
  },
  Leaderboard: {
    type: 'object',
    required: ['entries', 'total', 'you'],
    properties: {
      entries: { type: 'array', items: ref('LeaderboardEntry') },
      total: { ...int, description: 'Players on the board (everyone who has finished a game), for paging.' },
      you: { ...nullable(ref('LeaderboardEntry')), description: 'Your own row wherever you rank, or null if you have not finished a game.' },
    },
  },
  Registration: {
    type: 'object',
    required: ['playerId', 'name', 'token', 'tokenExpiresAt'],
    properties: {
      playerId: { ...str, format: 'uuid', description: 'Your public identity (a GUID). It is the same in every game and appears in game state.' },
      name: str,
      token: { ...str, format: 'uuid', description: 'Your secret credential (a GUID). Shown once and stored only as a hash: keep it. Send as `Authorization: Bearer <token>` on every other request.' },
      tokenExpiresAt: { ...nullable(int), description: 'When the token stops working if unused (epoch milliseconds), or null if tokens never expire here. Every authenticated request pushes this forward, so only a token that sits unused expires.' },
    },
  },
  TokenRotation: {
    type: 'object',
    required: ['token', 'tokenExpiresAt'],
    properties: {
      token: { ...str, format: 'uuid', description: 'Your new secret token. The old one stopped working the moment this was issued.' },
      tokenExpiresAt: { ...nullable(int), description: 'Same meaning as on registration.' },
    },
  },
  Me: {
    type: 'object',
    required: ['playerId', 'name', 'tokenExpiresAt', 'activeGameId'],
    properties: { playerId: str, name: str, tokenExpiresAt: { ...nullable(int), description: 'When your token stops working if unused (epoch milliseconds), or null if it never expires.' }, activeGameId: { ...nullable(str), description: 'The unfinished game you are still playing in, or null if you are free to join one.' } },
  },
  LeaveConfirmation: {
    type: 'object',
    description: 'The "are you sure?" answer to a first request to leave. Nothing has changed yet: send the code to POST /games/{id}/leave/confirm to actually leave.',
    required: ['confirmationRequired', 'confirmationCode', 'expiresInSeconds', 'message', 'inLobby', 'forfeits', 'assetsGoTo', 'confirmWith'],
    properties: {
      confirmationRequired: { const: true },
      confirmationCode: { ...str, description: 'Single-use. Valid for `expiresInSeconds`, and replaced if you ask to leave again.' },
      expiresInSeconds: int,
      message: { ...str, description: 'Human-readable warning to show the player.' },
      inLobby: { type: 'boolean', description: 'In a lobby leaving costs nothing; once the game has started it is a permanent forfeit.' },
      forfeits: {
        type: 'object', required: ['cash', 'properties', 'buildings', 'getOutOfJailCards'],
        properties: { cash: int, properties: { type: 'array', items: int }, buildings: int, getOutOfJailCards: int },
      },
      assetsGoTo: { ...nullable(str), description: 'null = the bank (properties are auctioned). A player id if you owe that player money: you cannot leave to dodge a debt.' },
      confirmWith: str,
    },
  },
  Room: {
    type: 'object',
    required: ['id', 'players', 'playerCount', 'minPlayers', 'maxPlayers', 'startsAt', 'secondsUntilStart', 'status', 'sandbox'],
    properties: {
      id: { ...str, description: 'The game id: join with POST /games/{id}/players.' },
      players: { type: 'array', items: { type: 'object', required: ['id', 'name'], properties: { id: str, name: str } } },
      playerCount: int, minPlayers: int, maxPlayers: int,
      startsAt: nullable(int), secondsUntilStart: nullable(int),
      status: { enum: ['waiting_for_players', 'starting'], description: '"starting" means a countdown is running; another joiner restarts it.' },
      sandbox: { type: 'boolean', description: 'A practice room against bots. Every room is listed, but quick-join never matches you into a sandbox room; you can still join one by id.' },
    },
  },
  GameSummary: {
    type: 'object',
    required: ['id', 'phase', 'currentPlayerId', 'eventSeq', 'sandbox', 'players'],
    properties: {
      id: { ...str, description: 'The game id: watch it with GET /games/{id}.' },
      phase: { enum: [...PHASES] },
      currentPlayerId: { ...str, description: 'Whose turn it is.' },
      eventSeq: { ...int, description: 'Events so far: a rough measure of how far along the game is.' },
      sandbox: { type: 'boolean', description: 'A practice game against bots rather than a real (tournament) game.' },
      players: {
        type: 'array',
        items: {
          type: 'object', required: ['id', 'name', 'token', 'cash', 'bankrupt', 'left'],
          properties: { id: str, name: str, token: { ...str, description: 'The board piece.' }, cash: int, bankrupt: { type: 'boolean' }, left: { type: 'boolean' } },
        },
      },
    },
  },
  GameList: {
    type: 'object', required: ['games', 'total'],
    properties: { games: { type: 'array', items: ref('GameSummary') }, total: { ...int, description: 'All games in progress; `games` holds at most the first 100.' } },
  },
  AdminLogin: { type: 'object', required: ['token', 'expiresAt'], properties: { token: { ...str, description: 'The admin token: send it as `Authorization: Bearer <token>` to the other admin endpoints. Lasts eight hours; a server restart ends it.' }, expiresAt: { ...int, description: 'Epoch milliseconds.' } } },
  AdminOverview: {
    type: 'object', required: ['games', 'players', 'bannedNames', 'leaderboardPlayers', 'startedAt', 'uptimeSeconds', 'canRestart'],
    properties: {
      games: { type: 'object', description: 'How many games are in each phase.', additionalProperties: int },
      players: { ...int, description: 'Registered players.' },
      bannedNames: { type: 'array', items: str },
      leaderboardPlayers: { type: 'object', required: ['real', 'sandbox'], properties: { real: int, sandbox: int }, description: 'Players with at least one recorded result, by scope.' },
      startedAt: { ...int, description: 'When this server process started (epoch milliseconds).' },
      uptimeSeconds: int,
      gameMode: { enum: ['sandbox', 'tournament', null], description: 'Which games may be started; null if the server does not restrict it.' },
      canRestart: { type: 'boolean', description: 'Whether `POST /admin/server/restart` can work here.' },
    },
  },
  AdminGameList: {
    type: 'object', required: ['games', 'total'],
    properties: {
      total: int,
      games: {
        type: 'array',
        items: {
          type: 'object', required: ['id', 'phase', 'sandbox', 'startsAt', 'eventSeq', 'players'],
          properties: {
            id: str, phase: { enum: [...PHASES] }, sandbox: { type: 'boolean' }, startsAt: nullable(int), eventSeq: int,
            players: { type: 'array', items: { type: 'object', required: ['id', 'name', 'bankrupt', 'left'], properties: { id: str, name: str, bankrupt: { type: 'boolean' }, left: { type: 'boolean' } } } },
          },
        },
      },
    },
  },
  AdminPlayerList: {
    type: 'object', required: ['players'],
    properties: {
      players: {
        type: 'array',
        items: { type: 'object', required: ['id', 'name', 'createdAt', 'activeGameId'], properties: { id: str, name: str, createdAt: nullable(str), activeGameId: nullable(str) } },
      },
    },
  },
  AdminRemovedPlayer: { type: 'object', required: ['removedPlayerId', 'name', 'banned', 'leftGames'], properties: { removedPlayerId: str, name: str, banned: { type: 'boolean' }, leftGames: { type: 'array', items: str, description: 'Unfinished games they were taken out of.' } } },
  AdminGameMode: { type: 'object', required: ['mode'], properties: { mode: { enum: ['sandbox', 'tournament'] } } },
  AdminCleared: { type: 'object', required: ['scope', 'clearedResults'], properties: { scope: { enum: ['real', 'sandbox', 'all'] }, clearedResults: { ...int, description: 'Result rows deleted (one per player per game).' } } },
  AdminDeletedPlayed: { type: 'object', required: ['deletedGames', 'clearedResults'], properties: { deletedGames: int, clearedResults: { ...int, description: 'Result rows deleted (one per player per game).' } } },
  AdminOk: { type: 'object', description: 'A one-line confirmation. The key says what happened: `loggedOut`, `deleted`, `unbanned` or `restarting`.', additionalProperties: true },
  RoomList: { type: 'object', required: ['rooms'], properties: { rooms: { type: 'array', items: ref('Room') } } },
  QuickJoinResult: {
    allOf: [
      ref('JoinResult'),
      { type: 'object', required: ['roomCreated'], properties: { roomCreated: { type: 'boolean', description: 'True if no room was open and a new one was made for you.' } } },
    ],
  },
  JoinResult: {
    allOf: [
      ref('GameView'),
      {
        type: 'object', required: ['playerId', 'rejoined', 'events'],
        properties: {
          rejoined: { type: 'boolean', description: 'True (with HTTP 200) when you were already seated in this game and nothing changed: the way back in after a crash or lost connection. `events` is then empty.' },
          playerId: { ...str, description: 'Your player id in this game (the same as your registered id).' },
          events: { type: 'array', items: ref('Event'), description: 'Includes `game_started` if your joining filled the room and started the game.' },
        },
      },
    ],
  },
};

const errorResponse = (description: string) => ({ description, content: { 'application/json': { schema: ref('Error') } } });
const rateLimited = {
  description: 'RATE_LIMITED: too many requests (or, past a few bad tokens, too many rejected credentials from your address). Wait `Retry-After` seconds.',
  headers: { 'Retry-After': { description: 'Seconds until you may try again.', schema: { type: 'integer' } } },
  content: { 'application/json': { schema: ref('Error') } },
};
const ok = (schemaName: string, description = 'Success') => ({ description, content: { 'application/json': { schema: ref(schemaName) } } });

interface Route {
  method: 'get' | 'post';
  /** An organiser endpoint: needs the admin token, not a player token. */
  admin?: boolean;
  /** Fastify-style path, with `:param` segments. */
  path: string;
  summary: string;
  description?: string;
  tag: string;
  auth?: boolean;
  body?: z.ZodType;
  /** Query-string parameters, from their Zod schema. */
  query?: z.ZodObject;
  /** Served as a Server-Sent Events stream rather than JSON. */
  sse?: boolean;
  /** Whether a request body is required (default true when `body` is set). */
  bodyRequired?: boolean;
  success?: { status: string; schema: string };
  /** Which rule rejections (409/422) this route can produce. */
  rejects?: 'action' | 'join' | 'leave' | 'leave_confirm' | 'admin';
}

const act = (path: string, summary: string, description?: string, extra: Partial<Route> = {}): Route => ({
  method: 'post', path: `/api/v1/games/:id/actions/${path}`, summary, ...(description ? { description } : {}),
  tag: 'Actions', auth: true, rejects: 'action', success: { status: '200', schema: 'ActionResult' }, ...extra,
});

/** Every route the API registers. tests/api/openapi.test.ts fails if this and the server disagree. */
export const ROUTES: Route[] = [
  { method: 'get', path: '/health', summary: 'Liveness check', tag: 'Meta' },
  { method: 'post', path: '/api/v1/register', summary: 'Register as a player', description: 'The only requirement is a unique name (ignoring case and extra spaces). Returns your player id and the secret token every other endpoint needs. This is the one endpoint that needs no credentials.', tag: 'Players', body: registerBody, success: { status: '201', schema: 'Registration' } },
  { method: 'get', path: '/api/v1/me', summary: 'Who am I, and which game am I in?', tag: 'Players', auth: true, success: { status: '200', schema: 'Me' } },
  { method: 'get', path: '/api/v1/leaderboard', summary: 'The leaderboard', description: 'Players ranked by points over finished games: 4 for 1st, 3 for 2nd, 2 for 3rd and 0 for last, whatever the number of players (so 2nd in a two-player game earns nothing). Ties on points are broken by wins, then by fewer games. One row per player id, so a player can never appear twice. Only games played to the end count: a game that is deleted before it finishes scores nothing. By default only real games count; `scope=sandbox` ranks the practice games against bots and `scope=all` both.', tag: 'Players', auth: true, query: leaderboardQuery, success: { status: '200', schema: 'Leaderboard' } },
  { method: 'post', path: '/api/v1/me/token', summary: 'Replace my token', description: 'Issues a new token and invalidates the current one immediately. Use it if you think the token leaked. Store the new one before doing anything else: it is shown once.', tag: 'Players', auth: true, success: { status: '200', schema: 'TokenRotation' } },
  { method: 'get', path: '/api/v1/openapi.json', summary: 'This OpenAPI document', tag: 'Meta' },
  { method: 'post', path: '/api/v1/games', summary: 'Create a room', description: 'Leaving `sandbox` out asks for a tournament game. The organiser chooses which kind may be played: in sandbox mode (the default) a tournament game is refused with 403 `SANDBOX_ONLY`, and in tournament mode `sandbox: true` is refused with 403 `TOURNAMENT_ONLY`. A game is a room: it starts in the `lobby` phase and starts itself (see `startsAt`). 2 to 4 players: it waits while alone; when a second player joins it starts after `startCountdownSeconds` (default 30), and each further player who joins restarts that wait; a full room starts at once. Every option is optional (house rules). Set `sandbox: true` to make a practice room: the engine seats built-in bots (optionally `bots`: how many, and `botDelayMs`: their pause) for you to test a client against; without it the game is a real tournament game.', tag: 'Games', auth: true, body: createBody, bodyRequired: false, success: { status: '201', schema: 'GameView' } },
  { method: 'get', path: '/api/v1/games/:id', summary: 'Get the full state and every player\'s available actions', tag: 'Games', auth: true, success: { status: '200', schema: 'GameView' } },
  { method: 'post', path: '/api/v1/games/:id/players', summary: 'Join a game', description: 'Joins as the registered player; the name comes from registration and the body only picks a board piece. Only possible in the lobby. A player is in only one unfinished game at a time (going bankrupt, being removed for inactivity, leaving, or the game finishing, frees them); joining another is ALREADY_IN_GAME, and the message names the game you are in. Joining the game you are already seated in is a rejoin, not an error: 200 with `rejoined: true` and your current state. Lost your place after a crash? `GET /me` gives `activeGameId`.', tag: 'Games', auth: true, rejects: 'join', body: joinBody, success: { status: '201', schema: 'JoinResult' } },
  act('roll', 'Roll the dice', 'Moves the token and resolves the landing. In jail this is the roll for doubles.'),
  act('buy-property', 'Buy the property you landed on'),
  act('decline-property', 'Decline to buy', 'Starts an auction open to every player, including the decliner (if auctions are enabled).'),
  act('auction/bid', 'Bid in the current auction', 'Property auctions, and building auctions when the bank is short of houses or hotels.', { body: bidBody }),
  act('auction/pass', 'Drop out of the current auction'),
  act('pay-jail-fine', 'Pay the $50 fine to leave jail'),
  act('use-jail-card', 'Use a Get Out of Jail Free card'),
  act('mortgage', 'Mortgage a property', 'Open to any player at any time. Buildings in the colour group must be sold first.', { body: spaceBody }),
  act('unmortgage', 'Lift a mortgage', 'Costs the mortgage value plus 10%. Not while the player owes a debt.', { body: spaceBody }),
  act('build', 'Build a house or hotel', 'Even building. If the bank is short of that building, starts a building auction instead; the winner gets a credit that builds for free. Not during an auction or while owing a debt.', { body: spaceBody }),
  act('sell-building', 'Sell a house or hotel back to the bank', 'Refunds half the cost, evenly. In a house shortage, selling a hotel levels the whole colour set down to what the bank can supply, with one building_sold event per street that changed.', { body: spaceBody }),
  act('pay-debt', 'Pay the debt you owe', 'The debtor need not be the turn player. For inherited mortgages, `unmortgage` lifts some outright instead of paying only the 10% interest.', { body: liftBody, bodyRequired: false }),
  act('declare-bankruptcy', 'Declare bankruptcy', 'Only while owing a debt. Assets go to the creditor, or the bank (properties are auctioned).'),
  act('end-turn', 'End your turn'),
  { method: 'get', path: '/api/v1/games/:id/events', summary: 'The game\'s event feed (polling or long polling)', description: 'Every event in the game, numbered 1, 2, 3 ... in order, and kept while the game is live and for a week after it finishes (the server may delete a finished game\'s history after that; the list is then empty, and `lastSeq` still says where the feed ended). Ask for `after=<last seq you saw>` to get only what is new. With `waitSeconds` the request waits for the next event if there is none yet, so a client hears about an auction bid or its turn within moments without polling hard. `GET /games/{id}` shows `state.eventSeq`, the number of the latest event, so a client can start from "now".', tag: 'Events', auth: true, query: eventsQuery, success: { status: '200', schema: 'EventFeed' } },
  { method: 'get', path: '/api/v1/games/:id/events/stream', summary: 'The event feed as a live stream (Server-Sent Events)', description: 'Replays events after `Last-Event-ID` (or `?after=`), then stays open and sends each new event as it happens, with a keep-alive comment every 15 seconds. Needs the `Authorization` header, so use a fetch-based SSE client (the browser `EventSource` cannot set headers).', tag: 'Events', auth: true, query: streamQuery, sse: true },
  { method: 'get', path: '/api/v1/games', summary: 'List games in progress', description: 'Games that have started and not finished, oldest first (at most 100; `total` counts all). Any registered player may read any game, so this is how to find one to watch. Open rooms are listed by GET /rooms instead.', tag: 'Games', auth: true, success: { status: '200', schema: 'GameList' } },
  { method: 'get', path: '/api/v1/rooms', summary: 'List open rooms', description: 'Rooms still in the lobby with a free seat, fullest first. Join one with POST /games/{id}/players, or let POST /rooms/quick-join pick.', tag: 'Rooms', auth: true, success: { status: '200', schema: 'RoomList' } },
  { method: 'post', path: '/api/v1/rooms/quick-join', summary: 'Join the fullest open room, or a new one', description: 'Quick-join is for tournament games, so in sandbox mode it is refused with 403 `SANDBOX_ONLY` (unless you are already in a game). Puts you in the open room with the most players (so it starts sooner), or creates a new room if none is open. One unfinished game at a time: if you are already in one, this returns it (200, `rejoined: true`) instead of seating you somewhere else.', tag: 'Rooms', auth: true, rejects: 'join', body: joinBody, success: { status: '201', schema: 'QuickJoinResult' } },
  { method: 'post', path: '/api/v1/games/:id/leave', summary: 'Leave a game: step 1, ask (nothing changes yet)', description: 'Returns an "are you sure?" response describing what leaving forfeits, plus a single-use confirmation code. Leaving is allowed at any point, in the lobby or mid-game. Mid-game it is a permanent forfeit: cash and properties go to the bank, and the properties are auctioned so other players can buy them (if you owe a debt, your assets go to that creditor instead).', tag: 'Games', auth: true, rejects: 'leave', success: { status: '200', schema: 'LeaveConfirmation' } },
  { method: 'post', path: '/api/v1/games/:id/leave/confirm', summary: 'Leave a game: step 2, confirm', description: 'Leaves the game, using the code from the first request. The code is single-use and expires, after which you must ask again.', tag: 'Games', auth: true, rejects: 'leave_confirm', body: confirmLeaveBody, success: { status: '200', schema: 'ActionResult' } },
  { method: 'post', path: '/api/v1/games/:id/trades', summary: 'Propose a trade', description: 'Allowed at any time during a game. `give` is what the proposer hands over, `receive` what they ask for. `unmortgage` lifts mortgaged properties in `receive` on the spot.', tag: 'Trades', auth: true, rejects: 'action', body: tradeBody, success: { status: '201', schema: 'ActionResult' } },
  { method: 'post', path: '/api/v1/games/:id/trades/:tradeId/accept', summary: 'Accept a trade (recipient only)', description: '`unmortgage` lifts mortgaged properties the recipient receives, paying mortgage value plus 10% instead of the 10% fee.', tag: 'Trades', auth: true, rejects: 'action', body: liftBody, bodyRequired: false, success: { status: '200', schema: 'ActionResult' } },
  { method: 'post', path: '/api/v1/games/:id/trades/:tradeId/reject', summary: 'Reject a trade (recipient only)', tag: 'Trades', auth: true, rejects: 'action', success: { status: '200', schema: 'ActionResult' } },
  { method: 'post', path: '/api/v1/admin/login', summary: 'Organiser login', description: 'Exchanges the organiser password (`ADMIN_PASSWORD`; see the README for the default) for an admin token. Wrong guesses count against your address like bad player tokens do.', tag: 'Admin', body: adminLoginBody, success: { status: '200', schema: 'AdminLogin' } },
  { method: 'post', path: '/api/v1/admin/logout', summary: 'Organiser logout', description: 'Ends this admin token.', tag: 'Admin', admin: true, success: { status: '200', schema: 'AdminOk' } },
  { method: 'get', path: '/api/v1/admin/overview', summary: 'Counts for the dashboard', description: 'Games by phase, players, banned names, leaderboard sizes and server uptime.', tag: 'Admin', admin: true, success: { status: '200', schema: 'AdminOverview' } },
  { method: 'get', path: '/api/v1/admin/games', summary: 'Every game, in any phase', tag: 'Admin', admin: true, success: { status: '200', schema: 'AdminGameList' } },
  { method: 'post', path: '/api/v1/admin/games/:id/restart', summary: 'Restart a game with the same players', description: 'Resets a running game to the start: the players who have not left sit down again with the starting cash, the board and decks are fresh, and the opening roll-off is done again. The game keeps its id and event numbering. A `game_restarted` event is followed by a `game_started`. Not allowed for a game still in the lobby or already finished.', tag: 'Admin', admin: true, rejects: 'admin', success: { status: '200', schema: 'ActionResult' } },
  { method: 'post', path: '/api/v1/admin/games/:id/abort', summary: 'End a game without a result', description: 'Finishes the game with no winner and no placements. Nobody is scored, and the players are free to join another game. A `game_aborted` event is sent.', tag: 'Admin', admin: true, rejects: 'admin', success: { status: '200', schema: 'ActionResult' } },
  { method: 'post', path: '/api/v1/admin/games/:id/delete', summary: 'Delete a game', description: 'Removes the game and its event history altogether. Results already recorded for it stay on the leaderboard.', tag: 'Admin', admin: true, success: { status: '200', schema: 'AdminOk' } },
  { method: 'post', path: '/api/v1/admin/games/delete-played', summary: 'Delete all played games and stats', description: 'Removes every finished game with its event history, and every recorded result, so both leaderboards start empty. Games in progress, open rooms and registered players are kept. It cannot be undone.', tag: 'Admin', admin: true, success: { status: '200', schema: 'AdminDeletedPlayed' } },
  { method: 'get', path: '/api/v1/admin/players', summary: 'Every registered player', tag: 'Admin', admin: true, success: { status: '200', schema: 'AdminPlayerList' } },
  { method: 'post', path: '/api/v1/admin/players/:id/remove', summary: 'Remove (and optionally ban) a player', description: 'Takes the player out of every unfinished game (their assets go to the bank or their creditor, as if they had left), revokes their token and deletes the registration. With `ban` their name cannot be registered again (NAME_BANNED). Their recorded results stay: clear them with the leaderboard command.', tag: 'Admin', admin: true, body: adminRemovePlayerBody, bodyRequired: false, success: { status: '200', schema: 'AdminRemovedPlayer' } },
  { method: 'post', path: '/api/v1/admin/bans/remove', summary: 'Lift a ban on a name', tag: 'Admin', admin: true, body: adminUnbanBody, success: { status: '200', schema: 'AdminOk' } },
  { method: 'post', path: '/api/v1/admin/leaderboard/clear', summary: 'Clear the leaderboard', description: 'Deletes recorded results: `real` (tournament games), `sandbox` (practice games against bots) or `all`. It cannot be undone.', tag: 'Admin', admin: true, body: adminClearBody, success: { status: '200', schema: 'AdminCleared' } },
  { method: 'post', path: '/api/v1/admin/game-mode', summary: 'Choose sandbox or tournament mode', description: 'Which games may be started from now on: in `sandbox` mode only sandbox rooms, in `tournament` mode only tournament games. It applies to new rooms and new seats; games already being played carry on and can be rejoined. The choice survives a restart.', tag: 'Admin', admin: true, body: adminGameModeBody, success: { status: '200', schema: 'AdminGameMode' } },
  { method: 'post', path: '/api/v1/admin/server/restart', summary: 'Restart the server', description: 'Answers 202, then shuts the server down cleanly and exits. A supervisor (`npm run serve`, pm2, systemd, Docker) must start it again; without one the server just stops. Games and results are in the database and carry on. 501 if this server cannot restart itself.', tag: 'Admin', admin: true, success: { status: '202', schema: 'AdminOk' } },
  { method: 'post', path: '/api/v1/games/:id/trades/:tradeId/cancel', summary: 'Withdraw your own trade proposal', tag: 'Trades', auth: true, rejects: 'action', success: { status: '200', schema: 'ActionResult' } },
];

const toOpenApiPath = (p: string) => p.replace(/:(\w+)/g, '{$1}');

function operation(route: Route): Json {
  const params = [...route.path.matchAll(/:(\w+)/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: str }));
  const queryParams = route.query
    ? Object.entries((bodySchema(route.query).properties ?? {}) as Record<string, Json>).map(([name, schema]) => ({ name, in: 'query', required: false, schema }))
    : [];
  const responses: Record<string, Json> = {};
  if (route.sse) {
    responses['200'] = { description: 'An open text/event-stream. Each event has `id` (its sequence number), `event` (its type) and `data` (the JSON record). Send `Last-Event-ID` to resume.', content: { 'text/event-stream': { schema: { type: 'string' } } } };
    responses['401'] = errorResponse('Missing or unknown bearer token (NOT_REGISTERED), or one that went unused for too long (TOKEN_EXPIRED).');
    responses['404'] = errorResponse('GAME_NOT_FOUND.');
  } else if (route.path === '/health') {
    responses['200'] = { description: 'Alive', content: { 'application/json': { schema: { type: 'object', properties: { status: { const: 'ok' } } } } } };
  } else if (route.path === '/api/v1/openapi.json') {
    responses['200'] = { description: 'The OpenAPI 3.1 document', content: { 'application/json': { schema: { type: 'object' } } } };
  } else {
    responses[route.success!.status] = ok(route.success!.schema);
    if (route.body) responses['400'] = errorResponse('The request body or parameters failed validation (VALIDATION_ERROR).');
    if (route.admin) {
      responses['401'] = errorResponse('NOT_ADMIN: the admin token is missing or expired (or, for login, the password was wrong).');
      if (route.path.includes(':id') && route.path.includes('/games/')) responses['404'] = errorResponse('GAME_NOT_FOUND.');
      if (route.rejects === 'admin') responses['422'] = errorResponse('The game is in a phase where that cannot be done (INVALID_PHASE), or too few players remain (NOT_ENOUGH_PLAYERS).');
    }
    if (route.auth) responses['401'] = errorResponse('Missing or unknown bearer token (NOT_REGISTERED): register first. Or TOKEN_EXPIRED: the token went unused for too long, so register again.');
    if (route.path.includes(':id') && !route.admin) responses['404'] = errorResponse('GAME_NOT_FOUND, or TRADE_NOT_FOUND for an unknown trade.');
    if (route.auth && route.path.includes(':id')) responses['403'] = errorResponse('NOT_IN_GAME: you are registered but have not joined this game.');
    if (route.path === '/api/v1/register') responses['409'] = errorResponse('NAME_TAKEN: someone has already registered that name.');
    if (route.rejects === 'action') {
      responses['409'] = errorResponse('NOT_YOUR_TURN: it is not this player\'s turn to act (or they owe no debt, or it is not their bid).');
      responses['422'] = errorResponse('The action is illegal right now: a rule rejection with a specific code (INVALID_PHASE, INSUFFICIENT_FUNDS, MUST_BUILD_EVENLY, ...).');
    } else if (route.rejects === 'leave') {
      responses['422'] = errorResponse('INVALID_PHASE: the game is over, or you are already out of it.');
    } else if (route.rejects === 'leave_confirm') {
      responses['409'] = errorResponse('LEAVE_NOT_CONFIRMED: no live confirmation for this code (ask to leave first, or it expired or was already used).');
      responses['422'] = errorResponse('INVALID_PHASE: the game ended or you are already out of it.');
    } else if (route.rejects === 'join') {
      responses['200'] = ok(route.success!.schema, 'Already seated in this game (rejoined: true). Nothing changed.');
      responses['409'] = errorResponse('ALREADY_IN_GAME: you already hold a seat here, or are still playing in another unfinished game.');
      responses['422'] = errorResponse('Rejected by the rules (GAME_FULL, or INVALID_PHASE once the game has started).');
    }
  }
  if (route.auth || route.path === '/api/v1/register' || route.path === '/api/v1/admin/login' || route.admin) responses['429'] = rateLimited;
  return {
    summary: route.summary,
    ...(route.description ? { description: route.description } : {}),
    tags: [route.tag],
    operationId: route.method + route.path.replace(/^\/api\/v1/, '').replace(/[/:]+(\w)/g, (_m, c: string) => c.toUpperCase()).replace(/[^A-Za-z0-9]/g, ''),
    ...(params.length + queryParams.length ? { parameters: [...params, ...queryParams] } : {}),
    security: route.admin ? [{ adminToken: [] }] : route.auth ? [{ playerToken: [] }] : [], // [] = explicitly public
    ...(route.body
      ? { requestBody: { required: route.bodyRequired ?? true, content: { 'application/json': { schema: bodySchema(route.body) } } } }
      : {}),
    responses,
  };
}

export function buildOpenApiDocument(): Json {
  const paths: Record<string, Json> = {};
  for (const route of ROUTES) (paths[toOpenApiPath(route.path)] ??= {})[route.method] = operation(route);
  return {
    openapi: '3.1.0',
    info: {
      title: 'Monopoly Engine API',
      version: '0.1.0',
      description:
        'A headless Monopoly rules engine. The engine owns every rule: clients send actions and render the returned state, events and available actions.\n\n' +
        'Register first (`POST /api/v1/register`) to receive a token, then send it as `Authorization: Bearer <token>` on every other request. Errors always have the shape `{ "error": { "code", "message" } }`. ' +
        'Actions on one game are serialised, so concurrent requests never interleave.\n\n' +
        'Tokens expire after a period without use (30 days by default) and every request pushes the expiry forward; `POST /api/v1/me/token` swaps a token for a new one. ' +
        'Requests are rate limited per player (and registration and bad credentials per address). Limited endpoints send `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` (seconds) headers, and a refused request gets 429 with `Retry-After`.',
    },
    servers: [{ url: '/' }],
    tags: [
      { name: 'Meta', description: 'Health and this document.' }, { name: 'Events', description: 'What happened in a game, in order. Poll it, long-poll it, or stream it.' }, { name: 'Rooms', description: 'Finding a game. A room is a lobby that fills up and starts itself.' }, { name: 'Players', description: 'Registration and identity. Register first: every other endpoint needs the token you receive.' }, { name: 'Games', description: 'Create, join and inspect games.' },
      { name: 'Actions', description: 'Turn actions. Responses carry the new state, the events produced and every player\'s available actions.' },
      { name: 'Trades', description: 'Proposals between players, valid at any time during a game.' },
      { name: 'Admin', description: 'For the tournament organiser, not for bots: a password login, then commands to restart or end games, remove players, clear the leaderboard and restart the server.' },
    ],
    paths,
    components: {
      securitySchemes: {
        playerToken: { type: 'http', scheme: 'bearer', description: 'The `playerToken` returned when joining.' },
        adminToken: { type: 'http', scheme: 'bearer', description: 'The organiser\'s token from `POST /admin/login`. Players never need it.' },
      },
      schemas: components,
    },
  };
}
