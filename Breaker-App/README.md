# Breaker-App

Tries to break the Work Monopoly engine, and logs each failure in enough detail to fix it.

## Run

Needs Node 22.13 or later, and `npm install` done in the repository root as well as here.

```
npm install
npm start                                   # dashboard on http://localhost:4100 (UI_PORT to override)
npm run break -- --seed 2 --games 120       # the same from the command line; exit code 1 if anything is found
npm run break -- --suites input,access      # only some suites
```

Each run starts its own copy of the engine from this repository's source: in memory, with seeded dice, on a free port bound to this machine. A running engine and its database are never touched. After changing the engine, start a new run; nothing needs restarting.

## What it attacks

| Suite | What it does |
|---|---|
| `input` | Malformed, oversized and wrongly typed requests on the action routes, odd ids, paths, queries and methods |
| `access` | Bad and replaced tokens, acting for others, look-alike names, seats requested all at once, organiser routes |
| `gameplay` | Many whole games with random legal moves mixed with forbidden ones, trades, leaving and repeated requests |
| `organiser` | Restart, abort, delete and remove-player in the middle of games |
| `clocks` | One-second turn, auction, debt and trade timers |
| `abuse` | Flooding with trade offers and rooms |
| `limits` | A second engine with small rate limits |

## How a fault is recognised

The checks in `src/oracle/` import nothing from the engine. They hold their own copy of the official board, rents and rules, so a mistake in the engine cannot hide in shared code.

- No request may give a 500, crash the server, hang or leak internals, and every error uses the standard shape.
- A refused request leaves the game exactly as it was.
- Money changes only as the events say, and prices, rents, refunds and movement follow the rules.
- After every move: 32 houses and 12 hotels exist, even building, no negative cash, one owner per property, nothing left queued, and so on.
- `availableActions` and `actionTargets` match what the rules allow, and everything offered is accepted.
- Every event matches its schema in `docs/openapi.json`.

A check can be wrong, or can disagree with a deliberate choice in `docs/rules-decisions.md`. Read the evidence before changing the engine.

## The log

Each run writes to `reports/<time>-seed<n>/`:

| File | Contents |
|---|---|
| `report.md` | Every distinct finding: what was tried, expected, actual, the request, the requests before it, the engine's error log, and what the run exercised |
| `finding-<n>.json` | The same, plus the game state before and after |
| `summary.json` | The list of findings and counts |
| `attempts.jsonl` | Every request sent and the start of each response |

Player tokens are replaced by `<token:name>`. Repeats of one fault are counted, not listed again.

A seed fixes the dice and the breaker's choices only up to the first requests sent all at once, whose order varies, so running a seed again may not show the same findings. Keep the report: its state before the failing request is enough to write an engine test. Rare faults need many games or several seeds.

## Layout

`src/host/` runs the engine, `src/suites/` attacks it, `src/oracle/` judges the answers, `src/log.ts` writes the report, `src/server.ts` and `public/` are the dashboard.

## Test

`npm test` plants faults to confirm the checks notice them, then does a short real run. `npm run typecheck`.
