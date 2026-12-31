# Monopoly viewer

A web page that shows a game as it is played: the board, the tokens walking round it, the dice, Chance and Community Chest cards as they are drawn, houses and hotels, mortgages, auctions, trades, jail, and a plain-English log. It is read-only (a spectator view). It is an ordinary client of the engine's HTTP API (`/api/v1`, described in `../docs/openapi.json`) and imports nothing from the engine at runtime.

Built with Vite, React and TypeScript.

## Run
1. Start the engine from the project root: `npm run dev` (port 3000).
2. In this folder: `npm install`, then `npm run dev`, and open http://localhost:5173.
3. The page opens a game at random from the ones being played, and lists all of them on the left. Click one to watch it. The list refreshes every few seconds; if nobody is playing, the page opens a game as soon as there is one. When the game you are watching ends (or is deleted), its result stays up for ten seconds and the page moves to another live game; if there is none, it waits and switches when one starts. The chosen game is in the address (`#/game/<id>`), so a link opens the same game.

Watching needs a registered identity like any other client. The page registers a throwaway name ("Viewer xxxxx") the first time and keeps its token in the browser's local storage. If the token expires, it registers again.

The engine sends no CORS headers, so the page calls `/api/v1` on its own address and Vite's dev (and preview) server proxies that to the engine. `ENGINE_URL` says where the engine is (default `http://localhost:3000`):

```
ENGINE_URL=http://localhost:3011 npm run dev
```

`npm run build` makes a static site in `dist/`. Serve it behind a reverse proxy that sends `/api` to the engine (or use `npm run preview`, which has the same proxy).

## Demo game
`http://localhost:5173/demo` (or the "+ demo game" link above the list) creates a game, seats four bots in it and sends you to watch it. The bots are the ones in `../bot`, run by the Vite server (browsers cannot run them), so this works with `npm run dev` and `npm run preview` but not on a static copy of `dist/`. They pause **one second** after every action so the game can be followed.

| Address | Meaning |
|---|---|
| `/demo` | four bots, a second between actions |
| `/demo?delay=250` | a different pause after each action, in milliseconds (0 to 10000) |
| `/demo?cash=300` | a different starting cash (a shorter game with less money) |

At most five demo games run at once. They stop when the server stops. The code is `demo/demoGames.ts`.

## Organiser dashboard
`http://localhost:5173/#/admin` asks for the organiser password (`ADMIN_PASSWORD` on the engine, default `monopoly`), then offers: restart, end or delete any game, remove or ban players, see the standings (tournament or practice), delete all played games with their stats, clear the leaderboard (tournament, practice or both) and restart the server. See the root README for what each command does and for running the engine under `npm run serve` so the restart button works. The page is not linked from the game list; go to the address directly.

## Leaderboard
`http://localhost:5173/#/leaderboard` shows the all-time standings: points, wins, games, win rate and points per game, 25 to a page, refreshed every 20 seconds. Two buttons switch between the **Tournament** board (the default) and the **Practice** board: games in sandbox rooms, including Murdo-App's practice games and batches, count only on the Practice board. The engine records every finished game in its database (`game_results`, kept even after the game itself is cleaned up and across restarts), so the totals accumulate for as long as the database does. With `STORAGE=memory` they last only until the engine stops. Demo games add their bots to the board. The bots have 30 fixed first names (`demo/roster.ts`); each registers once and is reused, so a name has one row however many demos it plays. Their tokens are kept in `demo/bots.json` (git-ignored), and a bot still seated in an unfinished game is skipped until the engine ends that game. To start the board afresh, delete the rows in the engine's `game_results` table (and `demo/bots.json` only if you also reset the engine's players).

## API documentation
`http://localhost:5173/#/docs` is a guide and reference for people building a bot or client: a quick start, the game loop, phases, which call each available action maps to, every error code, and every endpoint with its parameters, request body, responses and a curl example, followed by every event and model. The reference is built at run time from the engine's own `GET /api/v1/openapi.json`, so it cannot drift from the code; only the guide text (`src/docs/Guide.tsx`, `guideData.ts`) is written by hand, and `tests/docs.test.tsx` fails if it stops matching the committed `docs/openapi.json`. Each entry has an address, for example `#/docs/post-games-id-actions-roll`.

## How it works
- `src/useLiveGames.ts` polls `GET /games` (games that have started and not finished) for the list on the left; `src/GameList.tsx` draws it and picks the random one, and `src/nextGame.ts` decides when the page moves on by itself.
- `src/useViewer.ts` registers the viewer's identity.
- `src/useGame.ts` loads the game, then long-polls the event feed (`GET /games/:id/events`) and reloads the state after each batch. It stops when the game is over, and retries after a failure.
- `src/useWalkers.ts` and `src/walk.ts` turn a new position into steps, so a roll is seen as movement. Go To Jail and cards that move a token back or across the board are shown as a jump.
- `src/describe.ts` turns each event into a line of the log. Timers and countdowns are left out.
- `src/Board.tsx` and `src/layout.ts` draw the board on an 11 by 11 CSS grid, which scales with the window.
- `src/boardData.ts` is the board's names, prices and colours. The API's state says who owns each space, not how the board is laid out, so the page keeps a copy, **generated from the engine's board** by `npm run board`. `tests/board.test.ts` fails if it drifts.

## Test
`npm test` checks the board layout, token paths, the event text, the generated board against the engine's, and renders the board, players, auction panel and game list from fixture states. `npm run typecheck` checks the types.

## Limits
- It is read-only: nobody can play from the page yet.
- The list shows the first 100 games in progress, oldest first. A game that finishes drops off the list; the page keeps showing its final state until you pick another.
- Players choose any board piece name; the page has an icon for common ones (dog, hat, car, boot, ship and so on) and shows the first letter of anything else.
