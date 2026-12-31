import { ACTIONS, ERRORS, PHASES } from './guideData';
import { CodeBlock, Prose } from './parts';

const LOOP = `const BASE = 'http://localhost:3000/api/v1';
const headers = { Authorization: \`Bearer \${token}\`, 'Content-Type': 'application/json' };

async function call(method, path, body) {
  const res = await fetch(BASE + path, { method, headers, body: body && JSON.stringify(body) });
  const json = await res.json();
  if (!res.ok) throw Object.assign(new Error(json.error.message), json.error); // { code, message }
  return json;
}

let view = await call('GET', \`/games/\${gameId}\`);            // { state, availableActions, actionTargets }
while (view.state.phase !== 'finished') {
  const mine = view.availableActions[myId] ?? [];

  if (mine.includes('roll_dice')) {
    view = await call('POST', \`/games/\${gameId}/actions/roll\`); // every action returns the new view and its events
  } else if (mine.includes('buy_property')) {
    view = await call('POST', \`/games/\${gameId}/actions/buy-property\`);
  } else if (mine.includes('end_turn')) {
    view = await call('POST', \`/games/\${gameId}/actions/end-turn\`);
  } else {
    // Not our move: wait for something to happen (up to 25 s), then look again.
    await call('GET', \`/games/\${gameId}/events?after=\${view.state.eventSeq}&waitSeconds=25\`);
    view = await call('GET', \`/games/\${gameId}\`);
  }
}`;

const SANDBOX = `# A practice game against two bots (three seats: you and them)
curl -X POST http://localhost:3000/api/v1/games \\
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \\
  -d '{"sandbox":true,"maxPlayers":3,"bots":2,"botDelayMs":100}'
# -> { "state": { "id": "<game id>", "options": { "sandbox": true, "bots": 2, … }, … } }

curl -X POST http://localhost:3000/api/v1/games/<game id>/players \\
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"piece":"dog"}'
# -> the bots have sat down and the game has started`;

const STEPS = `# 1. Register once. The token is shown only this once: keep it.
curl -X POST http://localhost:3000/api/v1/register \\
  -H "Content-Type: application/json" -d '{"name":"MyBot"}'
# -> { "playerId": "…", "name": "MyBot", "token": "…", "tokenExpiresAt": … }
export TOKEN=<the token>

# 2. Make a sandbox room, then join it with a board piece. The engine's bots fill the other seats.
curl -X POST http://localhost:3000/api/v1/games \\
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"sandbox":true}'
# -> { "state": { "id": "<game id>", … }, … }
curl -X POST http://localhost:3000/api/v1/games/<game id>/players \\
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"piece":"dog"}'

# 3. Read the game, and what you may do in it.
curl http://localhost:3000/api/v1/games/<game id> -H "Authorization: Bearer $TOKEN"

# 4. When it is your move, do one of the actions listed for you.
curl -X POST http://localhost:3000/api/v1/games/<game id>/actions/roll -H "Authorization: Bearer $TOKEN"`;

const ERROR_SHAPE = `{ "error": { "code": "NOT_YOUR_TURN", "message": "It is not your turn" } }`;

/** The hand-written part of the documentation: how to get started and how the pieces fit. The reference follows. */
export function Guide() {
  return (
    <>
      <section id="guide-overview">
        <h2>Overview</h2>
        <p>
          This is a Monopoly rules engine with an HTTP API. The engine knows every rule; your bot never has to. You send an action
          (&ldquo;roll&rdquo;, &ldquo;buy&rdquo;, &ldquo;bid $120&rdquo;), the engine checks it against the rules and the current phase of the game,
          applies it, and answers with the new game state, what happened (<em>events</em>) and what each player may do next
          (<em>available actions</em>). An illegal action is refused with an error and changes nothing.
        </p>
        <ul>
          <li>JSON over HTTP, versioned under <code>/api/v1</code>. Everything below is relative to that. The engine listens on port 3000 by default.</li>
          <li>Money is whole dollars (integers). Board spaces are numbered <code>0</code> (Go) to <code>39</code>, clockwise.</li>
          <li>Every endpoint except <code>/register</code>, <code>/health</code> and <code>/openapi.json</code> needs <code>Authorization: Bearer &lt;token&gt;</code>. (The <code>Admin</code> endpoints in the reference are for the tournament organiser, not for bots: they need a separate admin token.)</li>
          <li>Requests to one game are handled one at a time, so two requests never interleave.</li>
          <li>The full machine-readable description is at <code>GET /api/v1/openapi.json</code> (OpenAPI 3.1). This page is built from it.</li>
        </ul>
      </section>

      <section id="guide-quickstart">
        <h2>Quick start</h2>
        <p>A few calls take you from nothing to your first move. Replace <code>localhost:3000</code> with wherever the engine runs (the box at the top of this page does it for the examples).</p>
        <CodeBlock code={STEPS} label="shell" />
        <p>
          <strong>The organiser chooses which games may be played.</strong> The calls above are for sandbox mode, the default, where
          leaving <code>sandbox</code> out (a tournament game), <code>POST /rooms/quick-join</code> and joining a tournament room are refused
          with <code>SANDBOX_ONLY</code>. In tournament mode, use <code>POST /rooms/quick-join</code> instead: sandbox games are refused with{' '}
          <code>TOURNAMENT_ONLY</code>.
        </p>
        <p>
          A room starts itself: 30 seconds after its second player joins (each further joiner restarts that wait), or at once when it holds four.
          Until then <code>state.phase</code> is <code>lobby</code>. You do not need to ask for a start.
        </p>
      </section>

      <section id="guide-sandbox">
        <h2>Testing against bots</h2>
        <p>
          To try your client without waiting for other people, make a <strong>sandbox</strong> room. Create it with <code>sandbox: true</code>, then join it by id:
        </p>
        <CodeBlock code={SANDBOX} label="shell" />
        <ul>
          <li>The engine seats the bots (<code>Bot Ada</code>, <code>Bot Bo</code>, ... with <code>bot: true</code> in the player list) when you join. <code>bots</code> is how many (1 to <code>maxPlayers - 1</code>); leave it out to fill every other seat. A full room starts at once.</li>
          <li>The bots play by themselves, pausing <code>botDelayMs</code> (default 250) before each action. Set it to 0 for the fastest games. They are not registered players: you cannot message them, and they have no token.</li>
          <li>A sandbox room is listed by <code>GET /rooms</code> and can be watched like any game, but quick-join never puts a stranger in it.</li>
          <li>Without <code>sandbox</code> a game is a real tournament game. Practice games are scored on a separate board (<code>GET /leaderboard?scope=sandbox</code>) and never touch the tournament standings.</li>
          <li>If every person leaves, the room is ended and the bots stop.</li>
        </ul>
      </section>

      <section id="guide-loop">
        <h2>The game loop</h2>
        <p>
          A bot is a loop: <strong>read, choose, act</strong>. Never work out legality yourself. The view holds, for every player,
          the actions they may take <em>right now</em> (<code>availableActions[playerId]</code>) and, for the actions that apply to a space,
          which spaces (<code>actionTargets[playerId]</code>). Pick from those and the engine will accept it.
        </p>
        <CodeBlock code={LOOP} label="JavaScript" />
        <ul>
          <li>Every action returns the new view <em>and</em> the <code>events</code> it produced, so you rarely need to fetch the state again.</li>
          <li>
            When it is not your move, wait on the event feed rather than polling:
            <code> GET /games/&#123;id&#125;/events?after=&lt;seq&gt;&amp;waitSeconds=25</code> returns as soon as something happens, or empty after 25 seconds.
            Carry on from the <code>lastSeq</code> it returns. There is also a live Server-Sent Events stream.
          </li>
          <li>A refused action (409 or 422) usually means your picture was stale, for example a timer fired. Fetch the game again and choose again.</li>
          <li>
            The engine does not wait for ever. The player it is waiting on has <code>turnSeconds</code> (60 by default) to roll, decide on a purchase or end the turn,
            and <code>debtSeconds</code> (120) to settle a debt; a bidder has <code>auctionTurnSeconds</code> (30). After that the engine acts for them. A player the engine has to act
            for six times in a row is removed from the game. <code>state.turnClock</code> and <code>state.auction.turnEndsAt</code> give the deadlines.
          </li>
        </ul>
      </section>

      <section id="guide-phases">
        <h2>Phases</h2>
        <p><code>state.phase</code> says where the game is, and so who can do what. Most actions are tied to it:</p>
        <table className="fields">
          <thead><tr><th>Phase</th><th>Who acts</th><th>What they can do</th></tr></thead>
          <tbody>
            {PHASES.map((p) => (
              <tr key={p.phase}>
                <td><code>{p.phase}</code></td>
                <td>{p.who}</td>
                <td><Prose text={p.what} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Some things are open to <em>every</em> player at <em>any</em> time during a game, whatever the phase: managing property (mortgage, unmortgage, build, sell a building),
          trading, and leaving. They show up in <code>availableActions</code> only when they would work. Building and unmortgaging are refused while you owe a debt, and building during an auction.
        </p>
      </section>

      <section id="guide-actions">
        <h2>Actions and the calls that perform them</h2>
        <p>
          <code>availableActions</code> uses these names. Each maps to one call (paths are relative to <code>/api/v1</code>). Bodies, responses and
          errors for each are in the reference below.
        </p>
        <table className="fields">
          <thead><tr><th>Action</th><th>Call</th><th>Body</th><th>When</th></tr></thead>
          <tbody>
            {ACTIONS.map((a) => (
              <tr key={a.action}>
                <td><code>{a.action}</code></td>
                <td><code>{a.call}</code></td>
                <td><code>{a.body}</code></td>
                <td><Prose text={a.when} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section id="guide-events">
        <h2>Events</h2>
        <p>
          Every action returns <code>events</code>: what happened, in order (a roll, a move, rent paid, a card drawn, a property bought). They let a client animate or log without comparing states.
          Every event is also recorded in the game&rsquo;s feed, numbered 1, 2, 3 and so on, and kept for the life of the game; <code>state.eventSeq</code> is the latest number.
          Read the feed with <code>GET /games/&#123;id&#125;/events</code>, or follow it live over Server-Sent Events. Events hold no hidden information (card order is never revealed).
          Each event has a <code>type</code> and its own fields; see <a href="#/docs/events">Events</a> below.
        </p>
      </section>

      <section id="guide-errors">
        <h2>Errors</h2>
        <p>Every error, from any endpoint, has this shape. Switch on <code>code</code>; <code>message</code> is for people.</p>
        <CodeBlock code={ERROR_SHAPE} label="JSON" />
        <table className="fields">
          <thead><tr><th>Code</th><th>HTTP</th><th>Meaning</th></tr></thead>
          <tbody>
            {ERRORS.map((e) => (
              <tr key={e.code}>
                <td><code>{e.code}</code></td>
                <td>{e.status}</td>
                <td><Prose text={e.meaning} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section id="guide-limits">
        <h2>Limits and lifetimes</h2>
        <ul>
          <li><strong>Rate limits.</strong> 300 requests a minute per player; 30 registrations an hour and 30 bad-token requests a minute per address. Limited endpoints send <code>RateLimit-Limit</code>, <code>RateLimit-Remaining</code> and <code>RateLimit-Reset</code> headers. A refused request gets 429 with <code>Retry-After</code> (seconds). Long-polling the event feed is much cheaper than polling the state. (These are the defaults; the person running the engine can change them.)</li>
          <li><strong>Tokens</strong> expire after 30 days without use, and every request pushes the expiry forward. <code>POST /me/token</code> swaps yours for a new one.</li>
          <li><strong>One game at a time.</strong> You are in only one unfinished game, lobby included. Leaving, going bankrupt, being removed for inactivity or the game finishing frees you; joining a different game before then is <code>ALREADY_IN_GAME</code>.</li>
          <li><strong>After a crash or lost connection.</strong> Keep your token and you can pick up where you left off: <code>GET /me</code> returns <code>activeGameId</code>, <code>GET /games/&#123;id&#125;</code> gives the state and your <code>availableActions</code>, and the event feed continues from the last <code>seq</code> you saw. Calling join (or quick-join) again for the game you are in just returns it (200, <code>rejoined: true</code>). You can only come back if the engine has not removed you for inactivity (<code>forfeitAfterTimeouts</code> missed turns in a row), and the engine keeps playing for you meanwhile. Lost the token too? Then the player cannot be recovered: register a new name.</li>
          <li><strong>Trades</strong> stay open for <code>tradeSeconds</code> (120 by default) and are checked again when accepted.</li>
          <li><strong>Points.</strong> A finished game scores 4, 3, 2 for first, second, third and 0 for last, whatever the number of players. <code>GET /leaderboard</code> ranks players.</li>
        </ul>
      </section>
    </>
  );
}
