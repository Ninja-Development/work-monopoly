# Monopoly bot

A Node.js bot that plays the game through the engine's HTTP API (`/api/v1`, described in `../docs/openapi.json`). It is a client like any other: it imports nothing from the engine, so it can only do what the API allows. It never needs to know a rule, because every response says which actions are legal (`availableActions` and `actionTargets`) and the bot only ever picks from those.

The engine's own sandbox bots (a room created with `sandbox: true`) reuse this package's decision code: `src/decide.ts`, `bidding.ts`, `trading.ts` and `board.ts` are pure functions that the engine imports directly, so changing how this bot plays changes how the sandbox bots play. Keep those files free of I/O and of imports from the engine.

## Run
1. Start the engine from the project root: `npm run dev` (it listens on port 3000).
2. In this folder: `npm install`, then `npm start`.

The bot registers, joins the fullest open room (or opens one), plays until the game ends and prints its place and points. A room starts 30 seconds after its second player joins, so start at least two bots, each with its own name and state file:

```
BOT_NAME=Alpha BOT_STATE_FILE=.bot-alpha.json npm start
BOT_NAME=Beta  BOT_STATE_FILE=.bot-beta.json  npm start
```

| Variable | Default | Meaning |
|---|---|---|
| `ENGINE_URL` | `http://localhost:3000` | Where the engine is |
| `BOT_NAME` | `Bot` | The name to register under (must be unique) |
| `BOT_PIECE` | `dog` | The board piece to play as |
| `GAME_ID` | none | Join this game instead of quick-joining a room |
| `BOT_DELAY_MS` | `250` | Pause after each move. Keeps the bot under the engine's default limit of 300 requests a minute; if it is limited anyway, it waits as long as the engine says |
| `BOT_STATE_FILE` | `.bot-state.json` | Where the bot keeps its token. The token is shown only once at registration, so a restarted bot reads it from here and carries on as the same player (and returns to its unfinished game). The file is git-ignored |

Stop a bot with Ctrl+C. It does not leave its game; run it again to carry on. If you delete the state file, the name stays registered and the bot will refuse to start: use a new `BOT_NAME`.

## How it plays
The policy is in `src/decide.ts`, a pure function from "what the engine says is legal" to one move, so it is easy to test and to improve:
- buys any property it lands on if it can afford it, and otherwise declines;
- rolls, uses a Get Out of Jail Free card if it has one (never pays the fine), and ends its turn;
- bids in an auction only for a property that **completes** a set it owns (up to 1.5 times the list price), **adds to** a set it has started (up to the list price), or **blocks** another player who owns every other space in that set and would complete it (up to 1.25 times). It raises by $10 at a time, never takes its cash below $100, never bids against itself, and passes on everything else, including house and hotel auctions. The limits and the reserve are constants in `src/bidding.ts`. A set counts for railroads and utilities too. It does not check whether a started set can still be completed: if a rival also holds a space in the group, it still bids to grow its share;
- **answers trade offers first**, before anything else on its turn. It accepts only a plain trade (cash and unmortgaged, unbuilt properties; no jail cards) that gives it strictly more than it gives up and leaves it at least $100 after any cash it has already promised in its own open proposals; otherwise it rejects;
- **proposes buy-offers** at the end of its **own** turn (only the player whose turn it is acts then; if every bot proposed at once, two bots holding one street each would buy each other's and swap for ever), and not in a colour group that already has a trade open, one open proposal at a time: for a street in a colour group it partly owns, held by another player, it offers 110% of an asking price (100% of list price, 150% if the sale completes the buyer's set, 200% if it would cost the seller their own full set, which it never offers for). It will pay up to 250% of list price to complete a set and 160% to grow one, and never offers cash that would take it below the reserve. Prices are integer percentages in `src/trading.ts`;
- **unmortgages** when its cash allows (cost plus the $100 reserve), preferring groups it owns entirely, since a game where everything is mortgaged collects no rent and never ends;
- builds when its cash is above $500 and the engine allows it, because a game where nobody builds never ends. It concentrates houses on the dearest group that already has the most, so hotels arrive before the bank's 32 houses are spread thin;
- in debt, pays as soon as it can, otherwise sells buildings, then mortgages, and declares bankruptcy only when nothing is left.

**Known limit:** trading is one simple kind (cash for a street). The bot does not trade railroads, utilities or jail cards, swap properties, or counter-offer.

## Layout
- `src/client.ts` is the typed API client: register, join, read state, every action, events (with long-polling), leaderboard. It waits out a 429 as long as the engine says.
- `src/decide.ts` is the policy, `src/bidding.ts` the auction rule, and `src/board.ts` the colour groups and prices it needs (the API gives ownership but not the board layout; `tests/board.test.ts` checks the copy against the engine's).
- `src/bot.ts` is the loop: sign in, find a game, play (waiting on the event feed when it is not the bot's move), report.
- `src/credentials.ts` saves the token, `src/config.ts` reads the settings, `src/types.ts` has the parts of the API the bot reads, `src/index.ts` is the entry point.

## Test
`npm test` runs the policy and client tests, and plays whole games against the real engine, which it starts itself on a spare port (in memory, no rate limits). Two tests seat four bots and check that the game **finishes**, that bots trade and bid, that the points and leaderboard are right, and that the engine never refuses a move, except one that arrives after the game has just ended; another ends a game by having a player leave and checks the bot sees it end and reports its win.
