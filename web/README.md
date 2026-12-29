# Work Monopoly viewer

A web page that shows a game as it is played: the board, the tokens walking round it, the dice, Chance and Community Chest cards as they are drawn, houses and hotels, mortgages, auctions, trades, jail, and a plain-English log. It is read-only (a spectator view). It is an ordinary client of the engine's HTTP API (`/api/v1`, described in `../docs/openapi.json`) and imports nothing from the engine at runtime.

Built with Vite, React and TypeScript.

## Run
1. Start the engine from the project root: `npm run dev` (port 3000).
2. In this folder: `npm install`, then `npm run dev`, and open http://localhost:5173.
3. The page opens a game at random from the ones being played, and lists all of them on the left. Click one to watch it. The list refreshes every few seconds; if nobody is playing, the page opens a game as soon as there is one. The chosen game is in the address (`#/game/<id>`), so a link opens the same game.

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

## How it works
- `src/useLiveGames.ts` polls `GET /games` (games that have started and not finished) for the list on the left; `src/GameList.tsx` draws it and picks the random one.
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
