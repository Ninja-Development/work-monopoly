# Work Monopoly viewer

A web page that shows a game as it is played: the board, the tokens walking round it, the dice, Chance and Community Chest cards as they are drawn, houses and hotels, mortgages, auctions, trades, jail, and a plain-English log. It is read-only (a spectator view). It is an ordinary client of the engine's HTTP API (`/api/v1`, described in `../docs/openapi.json`) and imports nothing from the engine at runtime.

Built with Vite, React and TypeScript.

## Run
1. Start the engine from the project root: `npm run dev` (port 3000).
2. In this folder: `npm install`, then `npm run dev`, and open http://localhost:5173.
3. Paste a game id, or open `http://localhost:5173/#/game/<id>` directly. A bot prints its game id when it joins; `POST /games` returns one too.

Watching needs a registered identity like any other client. Opening a game link registers a throwaway name ("Viewer xxxxx") and keeps its token in the browser's local storage; the start page lets you pick a name instead.

The engine sends no CORS headers, so the page calls `/api/v1` on its own address and Vite's dev (and preview) server proxies that to the engine. `ENGINE_URL` says where the engine is (default `http://localhost:3000`):

```
ENGINE_URL=http://localhost:3011 npm run dev
```

`npm run build` makes a static site in `dist/`. Serve it behind a reverse proxy that sends `/api` to the engine (or use `npm run preview`, which has the same proxy).

## How it works
- `src/useGame.ts` loads the game, then long-polls the event feed (`GET /games/:id/events`) and reloads the state after each batch. It stops when the game is over, and retries after a failure.
- `src/useWalkers.ts` and `src/walk.ts` turn a new position into steps, so a roll is seen as movement. Go To Jail and cards that move a token back or across the board are shown as a jump.
- `src/describe.ts` turns each event into a line of the log. Timers and countdowns are left out.
- `src/Board.tsx` and `src/layout.ts` draw the board on an 11 by 11 CSS grid, which scales with the window.
- `src/boardData.ts` is the board's names, prices and colours. The API's state says who owns each space, not how the board is laid out, so the page keeps a copy, **generated from the engine's board** by `npm run board`. `tests/board.test.ts` fails if it drifts.

## Test
`npm test` checks the board layout, token paths, the event text, the generated board against the engine's, and renders the board, players and auction panel from fixture states. `npm run typecheck` checks the types.

## Limits
- It is read-only: nobody can play from the page yet.
- There is no list of games in progress, because the API only lists open rooms. You need a game's id.
- Players choose any board piece name; the page has an icon for common ones (dog, hat, car, boot, ship and so on) and shows the first letter of anything else.
