# Murdo-App

A Node.js app that plays Monopoly by itself through the engine's HTTP API (`../docs/openapi.json`), with a web dashboard to manage it. It imports nothing from the engine.

## Run
Needs Node 22.13 or newer.

1. Start the engine from the project root: `npm run dev` (port 3000).
2. In this folder: `npm install`, then `npm start`.
3. Open <http://localhost:4000>.

On launch the bot registers as `Murdo`. It plays nothing until you choose a game under **Play**.

| Variable | Default | Meaning |
|---|---|---|
| `UI_PORT` | `4000` | Dashboard port |
| `UI_HOST` | `127.0.0.1` | Dashboard address. The dashboard has **no login**: anyone who can reach it controls the bot |
| `STATE_FILE` | `data/state.json` | Settings and the bot's token. Git-ignored; keep it, the token is issued only once |
| `STATS_DB` | `data/stats.db` | SQLite database of games played (see Statistics). Git-ignored |
| `ENGINE_URL`, `BOT_NAME` | `http://localhost:3000`, `Murdo` | Starting values for a new state file; afterwards use the dashboard |

To run two bots, give each its own `UI_PORT`, `STATE_FILE` and `BOT_NAME`.

## The dashboard
Three tabs: **Play**, **Compare strategies** and **Results & statistics**. Play shows setup and start options before a game, and the live board and activity during one.

- **Play.** A **Sandbox / Tournament** switch chooses what you start: a sandbox game against the engine's bots, or a tournament room (create or quick join). You can also join an open room from the list, or by game id. The engine's organiser chooses which kind is allowed, and it refuses the other. The bot then plays it by itself. A room starts itself once two or more players are in it.
- **Stop / Resume.** Stop leaves the bot seated; Resume carries on with the same game. While stopped, the engine's turn clock acts for it and eventually removes it.
- **Leave game.** Forfeits after a confirmation, and stops the bot.
- **Game and Activity.** Live board, players and a log. Bold lines are the bot's own moves.
- **Settings.** Engine address, name, piece, speed, whether to play another game afterwards, and strategy. Set these before starting; they save as you change them and are locked until the game is over or left.
- **Results.** This bot's games (with length in minutes and the winner) and the engine's leaderboard.
- **Compare strategy settings.** Runs a batch: see below.
- **Statistics.** The bot's record by game kind and by strategy, win rate by turn order, by colour group built and by property, and rent earned per property.

## Comparing strategy settings
Choose one setting, 2 to 5 values, how many games per value and how many opponents, then **Run batch**. The bot plays practice games at full speed, taking turns between the values, with your other settings as saved. Each value gets its win rate and the range the true rate is 95% likely to be in. Trust a difference only when the ranges do not overlap; small differences need hundreds of games per value.

- The engine limits each player to 300 requests a minute, which slows a batch badly. For batches, start it with `RATE_LIMIT_REQUESTS_PER_MINUTE=0`.
- One opponent is the default, so that every game reaches a winner.
- A game still going after 15,000 events is left and counted as `unfinished`, not as a loss.
- Stopping a batch discards the game in progress. Finished ones are kept.
- Results are relative to the engine's built-in bots; what beats them may not beat people.

## Statistics
Everything is kept in `data/stats.db`; open it with any SQLite tool to ask new questions.

| Table | One row per | Holds |
|---|---|---|
| `games` | game | practice or tournament, status, strategy at the start, winner, start and end, `duration_minutes`, turns |
| `players` | player in a game | turn order, place, points, final cash, properties and buildings, `minutes_survived` |
| `events` | engine event | type, who, the other side, space, amount, and the whole event as JSON |
| `moves` | move the bot made | action, reason, request body, cash afterwards |
| `snapshots` | player, at the end of each of the bot's turns | cash, properties, buildings, net worth |
| `spaces` | board space | name, colour group, price |
| `batches`, `batch_games` | comparison run, and each game in it | the setting compared, the value used, whether it finished |

For example, how the winner's net worth grew compared with the rest:

```sql
SELECT s.game_id, s.seq, p.name, p.place, s.net_worth
FROM snapshots s JOIN players p USING (game_id, player_id)
ORDER BY s.game_id, s.seq, p.place;
```

Only games the bot played are recorded. What can be known about the end of a game:

- **Tournament.** If the bot goes out, leaves or is stopped, the app keeps following the game (checking every 30 seconds while it runs) so the winner and full length are recorded.
- **Practice.** The engine ends the room when the bot goes out (status `aborted`), unless that leaves a single winner. The bot's place is recorded, but there is no winner, and the length is only as long as the bot lasted.
- A game that never finishes, or that the engine has deleted, has no length.

So the statistics about all players (turn order, building, properties) use only games with status `finished`. For practice games that means ones where the bot came first or second, which skews them. Tournament games, or practice with one opponent, do not have this bias.

## How it plays
It only picks from the `availableActions` and `actionTargets` the engine returns, so it holds no rules.
- Buys while it can keep its cash reserve, ignores the reserve to complete or block a set, and spends deeper into it to build towards a set or during its first 5 laps. If it is short for the last card of a set, it mortgages loose properties to afford it.
- Bids by value: more for a property that completes or blocks a set, or belongs to one nobody else has started.
- Builds where rent rises most per dollar, on anyone's turn, as the rules allow. It holds the cash until a rival could land on the set with their next roll, unless it has $400 or more to spare over its reserve.
- When a rival is that close and cash is short, it mortgages loose properties to get a set to three houses a street, where rents jump. While a set still wants houses it leaves loose properties mortgaged unless cash is plentiful.
- While a rival owns a whole street set, it stops at four houses, since a hotel would put four back in the bank for them to buy.
- Unmortgages when it can afford to.
- Offers cash, a spare property or both for every card a rival holds of a set it can complete (or bring to one short), at most three times per card, raising the price. It opens with cash at an amount the owner is likely to take, and once that has been refused it prefers to swap.
- Trades for sets: it will hand a rival their last card if the set it gets back is at least 0.8 times as strong. Strength allows for how much the set earns (orange and red most) and whether its owner has the cash to build on it. Otherwise it accepts a trade only if it gains more than it gives up, and never breaks up a set of its own.
- In jail before it has been round the board 5 times (counted each time it reaches Go), always gets out: it uses a Get Out of Jail Free card, or else pays the $50 (even out of its cash reserve). After its 5th lap the "In jail" setting decides; by default it leaves while much of the board is unowned and stays in once most property is owned.
- In debt, mortgages loose properties, then sells buildings, then mortgages sets, and only then goes bankrupt.

It does not make counter-offers, and trades no Get Out of Jail Free cards of its own accord.

## After a restart
If the app stops part way through a game, press **Resume**. When that game ends it carries on as first asked: with "Play another game when one ends" on, it starts the next one (the "Stop after games" count begins again).

## Layout
- `src/bot/`: `client.ts` (API calls), `strategy.ts` (decisions, no I/O), `trading.ts` (what holdings and trades are worth), `runner.ts` (the play loop), `board.ts` (names and prices, which the API does not provide)
- `src/web/server.ts`: the dashboard's server; `public/`: the page
- `src/store.ts`, `src/settings.ts`: saved state and its validation
- `src/stats/`: the database (`schema.ts`, `db.ts`) and the dashboard's statistics (`report.ts`)

## Test
`npm run typecheck` and `npm test`. The tests start a real engine on port 3917 (install the root project first), play two whole games, and check the strategy and dashboard.
