# Work Monopoly — Game Engine

## Aim

Build a **headless Monopoly rules engine** exposed through a **Node.js HTTP API**. The engine owns all game logic. Third-party applications (web UIs, mobile apps, bots) play the game by calling API endpoints.

This project is **only the engine**. It has no UI, rendering, or client code. A client sends actions such as "roll dice", "buy property", "mortgage property" or "build house". The engine validates each action, applies the rules, updates state, and returns the result.

## Focus

The engine is the single source of truth for everything that happens in a game:

- Game setup: creating games, adding and removing players, choosing tokens, turn order
- Turn flow: rolling dice, doubles, three-doubles-to-jail, ending a turn
- Movement: moving tokens, passing Go, landing effects
- Money: balances, rent, taxes, salaries, bank transactions, bankruptcy
- Property: buying, rent calculation, colour sets, railroads, utilities
- Mortgages: mortgaging, unmortgaging, interest
- Building: houses and hotels, even-building rule, bank supply limits, selling buildings
- Auctions: starting, bidding, passing, resolving
- Cards: Chance and Community Chest decks, shuffling, effects, Get Out of Jail Free
- Jail: entering, paying, using a card, rolling doubles, forced release
- Trading: proposing, accepting and rejecting trades of cash, property and cards
- Endgame: bankruptcy to a creditor or the bank, asset transfer, winner detection

The API is the product. Clients should never need to re-implement a rule. Responses must carry enough state and available-action information for a client to render and drive the game.

## Tech stack

- Node.js with **TypeScript** (strict mode)
- HTTP API via Express or Fastify (pick one and keep to it)
- Tests with Vitest or Jest
- Request validation with a schema library such as Zod
- Start with in-memory game storage behind a repository interface so persistence can be swapped in later

## Architecture rules

1. **Separate the engine from the API.** Rules live in a pure, framework-free core (`src/engine`). HTTP handlers (`src/api`) only validate input, call the engine and format output. The engine must not import Express, Fastify or any HTTP code.
2. **Deterministic and testable.** The engine takes dice and card shuffling through an injectable random source, so tests can seed outcomes.
3. **State transitions are explicit.** Model the game as state plus actions: `(state, action) -> newState + events`. Prefer immutable updates. Every action is validated against the current game phase, for example "awaiting roll", "awaiting buy decision", "auction in progress" or "must resolve debt".
4. **Reject illegal actions clearly.** Return a typed error with a machine-readable code and a human-readable message, for example `NOT_YOUR_TURN`, `INSUFFICIENT_FUNDS` or `MUST_BUILD_EVENLY`. Never let the game enter an invalid state.
5. **Emit events.** Each action returns a list of events (dice rolled, player moved, rent paid, property bought and so on) so clients can animate and log without diffing state.
6. **Expose available actions.** Game state responses include which actions the current player may legally take now.
7. **Support multiple concurrent games**, each with its own id. Serialise actions per game so two requests can't interleave.
8. **Rules data is configuration.** Board spaces, prices, rents, card decks and bank limits (32 houses, 12 hotels) live in data files, not scattered through logic. Allow house-rule options such as free-parking jackpot, starting cash and auction on or off.

## API conventions

- JSON over REST, versioned under `/api/v1`
- Resource-style routes with action endpoints, for example:
  - `POST /games` — create a game
  - `POST /games/:id/players` — join
  - `GET /games/:id` — full state and available actions
  - `POST /games/:id/actions/roll`
  - `POST /games/:id/actions/buy-property`
  - `POST /games/:id/actions/mortgage` / `unmortgage`
  - `POST /games/:id/actions/build` / `sell-building`
  - `POST /games/:id/actions/auction/bid`
  - `POST /games/:id/trades` and trade accept/reject routes
  - `POST /games/:id/actions/end-turn`
- Every action request identifies the acting player. Authentication can be a simple per-player token to start with, and must be a clean seam for stronger auth later.
- Consistent error shape: `{ "error": { "code": "...", "message": "..." } }`
- Document the API with an OpenAPI spec kept in sync with the code.

## Rules reference

Follow the **official Hasbro Monopoly rules** (standard US edition) by default. Be careful with the commonly mishandled rules:

- Doubles give another roll, and the third consecutive double sends the player to jail
- Unimproved rent doubles on a full colour set, but only if no property in the set is mortgaged
- Houses must be built evenly across a set and sold evenly
- No building on a set with a mortgaged property. Buildings must be sold before mortgaging
- Selling a building returns half its cost. Hotels are sold back down to houses
- If the bank has no houses left, building contends for the limited supply (this triggers an auction)
- Declined purchases go to **auction**, starting at any bid, open to all players including the decliner
- Mortgage value is 50% of the price. Unmortgaging costs the mortgage value plus 10%
- A player who can't pay must raise funds (sell buildings, mortgage). Otherwise they go bankrupt
- Bankruptcy to a player transfers all assets to that creditor. Bankruptcy to the bank puts properties up for auction
- Railroad and utility rent depends on how many the owner holds. Utility rent depends on the dice roll
- A player in jail still collects rent and may trade, mortgage and build

When a rule is ambiguous, pick the official behaviour, record the decision in `docs/rules-decisions.md`, and make it configurable if house variants differ.

## Testing

- Unit-test every rule in the engine in isolation with a seeded random source
- Test edge cases explicitly: triple doubles, bankruptcy chains, even-building, house shortages, mortgage and rent interaction, cards that move players, Get Out of Jail Free trades
- Add API-level tests that play through complete scenarios over HTTP
- Include at least one full simulated game (bots taking random legal actions) that must always finish without reaching an invalid state
- Do not consider a feature done until its tests pass

## Code conventions

- TypeScript strict mode, no `any`
- Small, single-purpose modules. One rule area per file (for example `rent.ts`, `jail.ts`, `auction.ts`)
- Money is stored as **integers**, with no floats
- Name actions and events in clear domain language
- Keep comments for the *why* (rule interpretations, edge cases), not the *what*

## Out of scope

- Any user interface or client app
- Real-time rendering or animation
- Payments, accounts or user profiles beyond what is needed to identify a player in a game
- Licensed branding or artwork. Use neutral names and data where required

## Working agreements

- Ask before making a major architectural decision that isn't covered here
- Keep `README.md` current with setup, run and test instructions
- Record notable rule interpretations in `docs/rules-decisions.md`
- Prefer simple, correct and well-tested over clever or fast
