import type { BotConfig } from './config.js';
import { ApiError, EngineClient } from './client.js';
import { loadLogin, saveLogin } from './credentials.js';
import { decide, type Move } from './decide.js';
import type { ActionResult, GameView } from './types.js';

export type Log = (message: string) => void;

/** What happened during a game, so a run (or a test) can say how it went. */
export interface PlayStats {
  moves: number;
  /** Moves the engine refused. The bot only picks legal moves, so this should stay 0. */
  rejected: number;
  /** What was refused and why, for each of them. */
  refusals: string[];
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Logs in with the saved token, or registers (and saves the token). Returns who the bot is. */
export async function ensureIdentity(client: EngineClient, config: BotConfig, log: Log): Promise<{ playerId: string; name: string }> {
  const saved = loadLogin(config.stateFile);
  if (saved && saved.name === config.name) {
    client.token = saved.token;
    try {
      const me = await client.me();
      log(`signed in as ${me.name}`);
      return { playerId: me.playerId, name: me.name };
    } catch (e) {
      // 401: the token expired or the server forgot us. Anything else is a real problem.
      if (!(e instanceof ApiError && e.status === 401)) throw e;
      log('saved token no longer works; registering again');
      client.token = null;
    }
  }
  try {
    const registration = await client.register(config.name);
    saveLogin(config.stateFile, { name: registration.name, playerId: registration.playerId, token: registration.token });
    log(`registered as ${registration.name}`);
    return { playerId: registration.playerId, name: registration.name };
  } catch (e) {
    if (e instanceof ApiError && e.code === 'NAME_TAKEN') {
      throw new Error(`The name "${config.name}" is already registered, and this bot has no saved token for it (${config.stateFile}). Set BOT_NAME to a different name.`);
    }
    throw e;
  }
}

/** The game this bot is in, joining one if it is free: the one in GAME_ID, or the fullest open room. */
export async function findGame(client: EngineClient, config: BotConfig, log: Log): Promise<string> {
  const me = await client.me();
  if (me.activeGameId) {
    log(`already in game ${me.activeGameId}`);
    return me.activeGameId;
  }
  const joined = config.gameId ? await client.join(config.gameId, config.piece) : await client.quickJoin(config.piece);
  log(`joined game ${joined.state.id}`);
  return joined.state.id;
}

function perform(client: EngineClient, gameId: string, move: Move): Promise<ActionResult> {
  switch (move.type) {
    case 'roll': return client.roll(gameId);
    case 'use_jail_card': return client.useJailCard(gameId);
    case 'buy': return client.buyProperty(gameId);
    case 'decline': return client.declineProperty(gameId);
    case 'bid': return client.bid(gameId, move.amount);
    case 'pass_auction': return client.passAuction(gameId);
    case 'pay_debt': return client.payDebt(gameId);
    case 'sell_building': return client.sellBuilding(gameId, move.spaceIndex);
    case 'mortgage': return client.mortgage(gameId, move.spaceIndex);
    case 'unmortgage': return client.unmortgage(gameId, move.spaceIndex);
    case 'build': return client.build(gameId, move.spaceIndex);
    case 'declare_bankruptcy': return client.declareBankruptcy(gameId);
    case 'end_turn': return client.endTurn(gameId);
    case 'propose_trade': return client.proposeTrade(gameId, move.offer);
    case 'accept_trade': return client.acceptTrade(gameId, move.tradeId);
    case 'reject_trade': return client.rejectTrade(gameId, move.tradeId);
  }
}

const describe = (move: Move) =>
  'spaceIndex' in move ? `${move.type} ${move.spaceIndex}`
  : 'amount' in move ? `${move.type} $${move.amount}`
  : 'offer' in move ? `${move.type} $${move.offer.give.cash} for space ${move.offer.receive.properties.join(',')}`
  : move.type;

/**
 * Plays until the game is over (or `signal` aborts): asks the engine what is legal, picks a move, does it.
 * When there is nothing to do it waits on the game's event feed instead of polling.
 */
export async function playGame(
  client: EngineClient,
  gameId: string,
  myId: string,
  { delayMs = 0, signal, log = () => undefined }: { delayMs?: number; signal?: AbortSignal; log?: Log } = {},
): Promise<{ view: GameView; stats: PlayStats }> {
  const stats: PlayStats = { moves: 0, rejected: 0, refusals: [] };
  let view = await client.game(gameId);
  let refused = 0;

  while (!signal?.aborted && view.state.phase !== 'finished') {
    const move = decide(view, myId);
    if (!move) {
      // Not our move: wait for the next event (up to 25 s, then look again in case a timer fired).
      await client.events(gameId, view.state.eventSeq, 25);
      view = await client.game(gameId);
      continue;
    }
    try {
      view = await perform(client, gameId, move);
      stats.moves++;
      refused = 0;
      log(describe(move));
      if (delayMs > 0) await sleep(delayMs);
    } catch (e) {
      // A refused move means our picture was stale (a timer fired, say). Look again rather than guess.
      if (!(e instanceof ApiError && (e.status === 409 || e.status === 422))) throw e;
      stats.rejected++;
      stats.refusals.push(`${describe(move)} in ${view.state.phase}: ${e.message}`);
      if (++refused >= 10) throw new Error(`The engine keeps refusing ${describe(move)}: ${e.message}`);
      log(`${describe(move)} refused (${e.code}); looking again`);
      view = await client.game(gameId);
      await sleep(100);
    }
  }
  return { view, stats };
}

/** The whole job: sign in, find a game, play it, report the result. */
export async function runBot(config: BotConfig, log: Log, signal?: AbortSignal): Promise<void> {
  const client = new EngineClient(config.baseUrl);
  const { playerId } = await ensureIdentity(client, config, log);
  const gameId = await findGame(client, config, log);
  const { view, stats } = await playGame(client, gameId, playerId, { delayMs: config.delayMs, ...(signal ? { signal } : {}), log });
  if (view.state.phase !== 'finished') return log('stopped before the game finished');
  const mine = view.state.placements.find((p) => p.playerId === playerId);
  log(`game over after ${stats.moves} moves: finished ${mine?.place ?? '?'} of ${view.state.placements.length}, ${mine?.points ?? 0} points`);
}
