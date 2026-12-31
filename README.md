# Work Monopoly Engine

Headless Monopoly rules engine exposed through a Node.js HTTP API. See [CLAUDE.md](CLAUDE.md) for aims and conventions.

## Setup
```
npm install
npm run dev        # http://localhost:3000 (PORT to override)
                   # games persist in data/monopoly.db (SQLite); see Persistence below
npm test
npm run typecheck
npm run build && npm start
```

## Layout
- `src/engine/` pure rules core (no HTTP imports): `game.ts` (transitions), `rules/` (one area per file), `data/` (board, cards, options)
- `src/store/` `GameRepository` interface with in-memory and SQLite implementations, `GameService` (per-game locking, player tokens)
- `src/api/` Fastify routes, validation (Zod), error mapping
- `tests/` engine unit tests, API scenario tests, and whole games played by bots over HTTP (`tests/api/fullGame.test.ts`) next to the engine-level random-play simulation (`tests/engine/simulation.test.ts`)
- `bot/` a separate package: a Node.js bot that plays through the HTTP API alone (see `bot/README.md`). Not part of the engine, and excluded from its build and tests
- `web/` a separate package: a read-only web page (Vite, React) that shows a game as it is played, through the HTTP API alone (see `web/README.md`). Not part of the engine either
- `Murdo-App/` a separate package: an autonomous player with a web dashboard, built on the HTTP API (see `Murdo-App/README.md`)
- `Breaker-App/` a separate package: attacks a private copy of the engine and logs every fault it finds (see `Breaker-App/README.md`)

## Usage
0. **Register first.** `POST /api/v1/register` `{name}` → `{playerId, name, token, tokenExpiresAt}`. The only requirement is a unique name (ignoring case and spacing) made of visible characters, in one alphabet where Latin, Cyrillic and Greek are concerned. `playerId` is your public GUID identity (the same in every game); `token` is your secret GUID, shown once. Every other endpoint (except `/health` and the OpenAPI document) needs `Authorization: Bearer <token>`; without it (or without the word `Bearer`) you get 401 `NOT_REGISTERED`. Every error, bad JSON and unknown routes included, has the shape `{ "error": { "code", "message" } }`. `GET /api/v1/me` shows who you are, when your token lapses and which game you are in. `GET /api/v1/leaderboard` ranks everyone by points (see Leaderboard below). See Security below for token expiry, token replacement (`POST /api/v1/me/token`) and rate limits.
1. **Rooms.** A game is a room that fills up and starts itself: 2 to 4 players. Alone, it waits. When a second player joins it starts after 30 seconds; each further player who joins restarts that 30 seconds; the 4th player starts it immediately. `state.startsAt` (epoch ms) tells clients when. There is no manual start. Find or make one:
   - `GET /api/v1/games` lists games being played (started, not finished), oldest first: players, whose turn, phase. It is how a client finds a game to watch
   - `GET /api/v1/rooms` lists open rooms (not empty, full or started), fullest first
   - `POST /api/v1/rooms/quick-join` `{piece}` joins the fullest open room, or creates one if none is open
   - `POST /api/v1/games` creates a room (optional `maxPlayers` 2-4, `startCountdownSeconds` 0-600, plus house rules; **the organiser chooses whether sandbox or tournament games are allowed** (see below). `sandbox: true` makes a practice room: the engine seats built-in bots when you join (`bots`: how many, default every other seat; `botDelayMs`: their pause, default 250) and plays them for you, and without it the game is a real tournament game); join it with the call below

   **Game mode.** The organiser switches between two modes on the dashboard (`#/admin`), or with `POST /api/v1/admin/game-mode` `{mode}`:
   - `sandbox` (the default): tournament games are refused with 403 `SANDBOX_ONLY`, including quick-join and taking a seat in a tournament room.
   - `tournament`: sandbox games are refused with 403 `TOURNAMENT_ONLY`.

   Games already being played carry on and can be rejoined. The choice survives restarts. `GAME_MODE` (`sandbox`, `tournament`, or `any` for no restriction) sets the mode only until the organiser first chooses. The `bot/` client's quick-join and Breaker-App need tournament games, so they are refused in sandbox mode.
   Then:
1. `POST /api/v1/games` → create (returns game id)
2. `POST /api/v1/games/:id/players` `{piece}` → join under your registered name and id. You are in only one unfinished game at a time, lobby included (409 `ALREADY_IN_GAME` for a second one). Asking to join the game you are already in is a rejoin: 200 with `rejoined: true` and your current state, so a client that crashed can come back with its token (`GET /me` gives `activeGameId`) unless the engine removed it for inactivity; a finished game or going bankrupt frees you
2b. **Turns have a clock too.** The player the game is waiting on (`state.turnClock` = `{playerId, phase, endsAt}`, epoch ms) has `turnSeconds` (default 60) to roll, decide on a purchase or end their turn, and `debtSeconds` (default 120) to settle a debt; set either to 0 for no limit. If time runs out the engine acts for them (`turn_timed_out`, then that action's own events): it rolls the dice, declines the purchase (so it goes to auction; it never spends their money), ends the turn, or, for an unsettled debt, declares bankruptcy. Each player or phase change starts a fresh window, announced by a `turn_timer_started` event. Trades and management by others don't reset it.

2d. **Trade proposals expire.** A proposal stays open for `tradeSeconds` (default 120; 0 = until answered or withdrawn). `trade.expiresAt` (epoch ms) says when; at that point it is withdrawn with a `trade_cancelled` event (reason `expired`), and accepting it after that gets `TRADE_NOT_FOUND`. Each proposal has its own deadline. Trades never block the game, so expiry doesn't count against anyone.

2c. **Absent players are removed.** Every time the engine has to act for a player (a turn or auction timeout) it counts against them; at `forfeitAfterTimeouts` in a row (default 6, about two idle turns; 0 = never) they are removed exactly as if they had left: assets to the bank (or to the player they owe), properties auctioned. The event is `player_forfeited_for_inactivity`, then `player_left`. Acting themselves (rolling, buying, bidding, passing and so on, but not trades or property management) resets `player.missedTurns` to 0.

2a. **Auctions have a turn timer.** Each bidder has `auctionTurnSeconds` (default 30; set 0 for no limit when creating the room) to bid or pass. `state.auction.turnEndsAt` (epoch ms) says when; if it passes, the bidder is passed automatically (an `auction_turn_timed_out` event), and the next bidder gets a fresh full window. Every bid hands the turn on, so every other bidder always gets a chance to respond to it.
2c. **Event feed.** Every event in a game is recorded, numbered 1, 2, 3 ... and kept for the life of the game, so clients never need to diff state. `state.eventSeq` is the latest number.
   - `GET /api/v1/games/:id/events?after=<seq>&limit=100&waitSeconds=0` returns `{events: [{seq, at, event}], lastSeq}`. With `waitSeconds` (up to 30) it waits for the next event if there is none yet (long polling): carry on with `after=lastSeq`.
   - `GET /api/v1/games/:id/events/stream` is the same feed as a live Server-Sent Events stream. It replays from `Last-Event-ID` (or `?after=`), then sends each new event as it happens. It needs the `Authorization` header, so use a fetch-based SSE client (the browser `EventSource` cannot set headers).
   - Every event type has its own schema in the OpenAPI document (`DiceRolledEvent`, `RentPaidEvent`, ...), and `Event` is the union of them, discriminated by `type`. The field lists are checked against the engine's `GameEvent` type at compile time, and a test validates every event from whole played games against them.
   - Anyone registered can read it (as with the game state). Events carry no hidden information: the deck order is never in them.
2b. **Leaving** takes two requests, at any point (lobby or mid-game). `POST /api/v1/games/:id/leave` changes nothing: it answers "are you sure?" with what you would forfeit and a single-use `confirmationCode` (valid 60 seconds). Then `POST /api/v1/games/:id/leave/confirm` `{confirmationCode}` actually leaves. In a lobby you are just removed. Mid-game it is a permanent forfeit: your cash and properties go to the bank, and the properties are auctioned so others can buy them (if you owe a debt, your assets go to that creditor instead)
3. Actions: `POST /api/v1/games/:id/actions/{roll|buy-property|...}` with `Authorization: Bearer <token>`. A registered player who has not joined the game gets 403 `NOT_IN_GAME` (they may still watch with `GET`)
4. `GET /api/v1/games/:id` → state, `availableActions` per player, and `actionTargets` (which spaces each mortgage/unmortgage/build/sell action can be applied to)
5. Debt: `POST .../actions/pay-debt` (optional body `{unmortgage: [...]}` to lift inherited mortgages) or `declare-bankruptcy` while `phase` is `resolving_debt`. The debtor need not be the turn player
6. Trades: `POST .../trades` `{toPlayerId, give:{cash,properties,jailCards}, receive:{...}}`, then `POST .../trades/:tradeId/{accept|reject|cancel}`. At any time; any player may propose or respond. A player may have 10 offers open at once. `propose` takes an optional `unmortgage: [space,...]` and `accept` an optional body `{unmortgage: [...]}` to lift mortgages on properties received, on the spot
7. Property actions: `POST .../actions/{mortgage|unmortgage|build|sell-building}` with `{"spaceIndex": n}`. Open to every player at any time (build and unmortgage not while owing a debt; build not during an auction). When the bank is short of houses, `build` starts a building auction, and selling a hotel levels its colour set down to what the bank can supply (one `building_sold` event per street that changed)

8. API reference: the OpenAPI 3.1 spec is served at `GET /api/v1/openapi.json` and committed as [docs/openapi.json](docs/openapi.json). Request bodies are generated from the same Zod schemas the handlers use. After changing a route or schema, run `npm run openapi`; a test fails if the committed file or the route list is out of date.

## Persistence
Games, registered players and rosters are stored in SQLite using Node's built-in `node:sqlite` (Node 22+, no native dependency; Node prints an "experimental" warning at startup). Each game is one JSON document, saved after every action, so a restart loses nothing and players keep their tokens. Waiting rooms' countdowns and running auctions' bidder deadlines are re-armed on startup, and anything whose deadline passed while the server was down is applied as soon as it is back. The event log is stored too. Old data is cleaned up automatically (see below), so the database does not grow for ever.
- `DATABASE_PATH` sets the file (default `data/monopoly.db`, created on first run, git-ignored).
- `STORAGE=memory` runs without a database, for throwaway servers.
- **Cleanup.** On startup and then every hour the server deletes what nobody is using. Each rule is set by an environment variable (whole numbers; `0` turns that rule off):

  | Variable | Default | What it deletes |
  |---|---|---|
  | `RETAIN_FINISHED_EVENTS_DAYS` | 7 | the event feed of a finished game, this long after it finished (the game itself stays, so its result can still be read) |
  | `RETAIN_FINISHED_GAMES_DAYS` | 30 | a finished game completely |
  | `ABANDON_IDLE_LOBBY_HOURS` | 24 | a room that has not changed in this long, freeing any player seated in it |
  | `ABANDON_IDLE_GAME_DAYS` | 7 | a started game nobody has acted in (only reachable with the turn clocks switched off) |
  | `DELETE_EXPIRED_PLAYERS_DAYS` | 7 | a registered player whose token expired this long ago and who holds no seat in any game, which frees their name |

  "Changed" means any action, join, leave or timer. Once a game's events are trimmed, `GET /games/:id/events` returns an empty list for it, but `lastSeq` and `state.eventSeq` still say where its feed ended. A registered player is only ever deleted by the last rule above; anyone who keeps using their token is safe. Invalid values stop the server from starting.
- Tokens are stored as SHA-256 hashes. Names are unique through a database constraint (so simultaneous registrations cannot both win), and a player joining is saved together with their seat in one transaction.
- Upgrading from the first persistence version (schema v1) keeps old games, but their seats have no registered owner, so they cannot be continued.
- The database schema is versioned (`PRAGMA user_version`); a file written by a newer server is refused.
- One server process should own the file: actions are serialised per game inside the process, not across processes. Running several instances needs a shared database such as Postgres behind the same `GameRepository` interface.

## Leaderboard
Points are awarded when a game finishes: **4** for 1st, **3** for 2nd, **2** for 3rd and **0 for last place, whatever the number of players**. So 2nd in a four-player game earns 3, but 2nd in a two-player game is last and earns nothing; in a three-player game the places pay 4, 3, 0.
- **Places.** The survivor is 1st. Everyone else is ranked by how late they went out (bankrupt, left or timed out all count the same), so the last player eliminated is 2nd. The finished game's `state.placements` and its `game_over` event list each player's place and points. Only players seated when the game started count, and only games played to the end score: a game deleted before it finishes scores nothing.
- **`GET /api/v1/leaderboard?limit=20&offset=0`** (token needed) returns `{entries, total, you}`. Each entry has `rank`, `playerId`, `name`, `points`, `games` and `wins`. There is one row per player id, so nobody appears twice, even if two players ever shared a name. `you` is your own row wherever you rank (null until you finish a game). Order is points, then wins, then fewer games; players level on all three share a rank (1, 1, 3). Only real (tournament) games count by default; `scope=sandbox` ranks practice games against bots and `scope=all` adds both.
- **Storage.** Results are written in the same transaction as the game's final save (SQLite table `game_results`, schema v6, one row per player per game, written once). They are kept when the finished game is cleaned up, and when a lapsed registration is deleted. Games finished before this feature have no recorded order, so they are not scored.

## Organiser dashboard and admin API
The web viewer has an organiser dashboard at `#/admin` (for example `http://localhost:5173/#/admin`). It asks for a password before showing anything. The password is `ADMIN_PASSWORD`, which **defaults to `monopoly`** (the server logs a warning while the default is in use). Set your own for anything but a local run.

The dashboard is a client of the admin API under `/api/v1/admin` (documented under the Admin tag of the OpenAPI document). `POST /admin/login` exchanges the password for an admin token that lasts eight hours and is held in memory, so a restart logs everyone out. A player token opens none of the admin endpoints, and an admin token opens none of the player ones. Wrong passwords count against the address like bad player tokens (`RATE_LIMIT_AUTH_FAILURES_PER_MINUTE`).

| Command | What it does |
|---|---|
| `GET /admin/overview`, `/games`, `/players` | Counts, every game in any phase, every registered player and the game they are in |
| `POST /admin/game-mode` `{mode}` | `sandbox` or `tournament`: which games may be started from now on (see Game mode above) |
| `POST /admin/games/:id/restart` | Starts a running game over with the same players (cash, board and decks reset, roll-off again). Same id and event numbering. Not for a lobby or a finished game. Events: `game_restarted`, then `game_started` |
| `POST /admin/games/:id/abort` | Ends a game with no winner and no scores; the players are free again. Event: `game_aborted` |
| `POST /admin/games/:id/delete` | Deletes a game and its history. Recorded results stay |
| `POST /admin/games/delete-played` | Deletes every finished game with its history and every recorded result, emptying both leaderboards. Games in progress, open rooms and players stay. Cannot be undone |
| `POST /admin/players/:id/remove` `{ban}` | Takes the player out of every unfinished game, revokes their token and deletes the registration. With `ban`, the name cannot register again (`NAME_BANNED`) |
| `POST /admin/bans/remove` `{name}` | Lifts a ban |
| `POST /admin/leaderboard/clear` `{scope}` | Deletes recorded results: `real`, `sandbox` or `all`. Cannot be undone |
| `POST /admin/server/restart` | Answers 202, shuts down cleanly and exits with code 75 |

**Restarting the server** only works if something starts it again. `npm run serve` (or `npm run serve:prod` for the built server) runs it under `scripts/supervise.mjs`, which restarts it on exit code 75 and passes any other exit code through. Under pm2, systemd or Docker, configure them to restart on exit. The restart button is only enabled when the server knows it is supervised (`SUPERVISED=1`, which `npm run serve` sets; set it yourself under pm2, systemd or Docker). Under `npm run dev` (`tsx watch`, which does not restart on exit) the button is disabled, so it can never just stop the server. After a restart the organiser logs in again.

## Security
- **Token expiry.** A token stops working `TOKEN_TTL_DAYS` (default 30; `0` = never) after it was last used. Every authenticated request pushes the expiry forward (written at most about once an hour), so a player who keeps playing never lapses. An expired token gets 401 `TOKEN_EXPIRED` and the player has to register again; the name is free again once the cleanup above has removed the old registration (a week later by default; sooner is not possible, since nothing proves the old owner is gone). Players registered before expiry existed get their first expiry the next time they use their token.
- **Replacing a token.** `POST /api/v1/me/token` returns a new token and kills the current one at once, for a player who thinks theirs leaked. The new one is shown once.
- **Rate limits.** Counted in memory per server process, with fixed windows. A refused request gets 429 `RATE_LIMITED`, a `Retry-After` header (seconds) and the usual error body. Responses from limited endpoints carry `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`. `/health` and the OpenAPI document are never limited. Each limit is a whole number; `0` turns it off:

  | Variable | Default | Limit |
  |---|---|---|
  | `ADMIN_PASSWORD` | `monopoly` | not a limit: the organiser dashboard's password (see above) |
  | `RATE_LIMIT_REGISTER_PER_HOUR` | 30 | registrations per client address per hour (failed attempts count) |
  | `RATE_LIMIT_REQUESTS_PER_MINUTE` | 300 | requests per registered player per minute, across every endpoint. A long-poll or an event stream counts once |
  | `RATE_LIMIT_AUTH_FAILURES_PER_MINUTE` | 30 | rejected tokens per client address per minute. Past it the address gets 429 for the rest of the minute, even with a good token |

- **Client address.** Limits that key on an address use the connection's address. Behind a reverse proxy set `TRUST_PROXY=true` so the address comes from `X-Forwarded-For`; leave it off otherwise, or callers could fake their address. Invalid values for any of these variables stop the server from starting.
- Tests build the server without limits or expiry unless asked, so they are unaffected; `src/index.ts` switches both on.

## Status
Implemented: full 40-space board data, movement and Go salary, doubles and three-doubles jail, jail exit (doubles, fine, card), landing on every space type (tax, Free Parking, Go To Jail), rent for streets, railroads and utilities, buy property, auctions (declined or unaffordable properties), mortgages and unmortgaging, building and selling houses/hotels with the even-build rule and bank supply limits, debt resolution (raise cash then pay), bankruptcy to a player or the bank, winner detection, and the Chance and Community Chest decks (shuffled per game, hidden order, Get Out of Jail Free cards), and trades (cash, properties and jail cards).

Every rule area in CLAUDE.md is now implemented. Remaining work: sign-in beyond a bearer token (passwords, a way back into a lapsed identity), and a multi-instance database if you need to scale out (rate-limit counters, like locks and timers, live in one process).
