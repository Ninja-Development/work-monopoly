/**
 * The demo bots' identities. A bot registers once under its name and is then reused, so each name has one
 * row on the leaderboard however many demo games it plays. The engine shows a token only once, so tokens are
 * kept in a file (one set per engine address) and checked before use.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ApiError, EngineClient } from '../../bot/src/client.ts';

export const MALE_NAMES = ['James', 'Oliver', 'Liam', 'Noah', 'Henry', 'Jack', 'Leo', 'Samuel', 'Daniel', 'Ethan', 'Lucas', 'Felix', 'Oscar', 'Theo', 'Max'];
export const FEMALE_NAMES = ['Emma', 'Olivia', 'Sophia', 'Grace', 'Chloe', 'Ruby', 'Lily', 'Hannah', 'Isla', 'Maya', 'Nora', 'Alice', 'Zoe', 'Ivy', 'Clara'];
export const BOT_NAMES: readonly string[] = [...MALE_NAMES, ...FEMALE_NAMES];

export interface BotLogin {
  playerId: string;
  token: string;
}
/** engine address -> bot name -> login */
type Saved = Record<string, Record<string, BotLogin>>;

export interface Bot extends BotLogin {
  name: string;
  client: EngineClient;
}

function read(file: string): Saved {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Saved;
  } catch {
    return {}; // a damaged file is the same as none
  }
}

export class Roster {
  /** Names playing a game right now. A bot sits in one game at a time. */
  private busy = new Set<string>();
  /** Registrations are done one at a time so two demos cannot both register the same name. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private engineUrl: string, private file: string, private names: readonly string[] = BOT_NAMES, private random: () => number = Math.random) {}

  /** Names not playing now. */
  idle(): number {
    return this.names.filter((n) => !this.busy.has(n)).length;
  }

  /** Takes `count` different idle bots at random, registering any that have never been used. */
  lease(count: number): Promise<Bot[]> {
    const run = this.queue.then(() => this.take(count));
    this.queue = run.catch(() => undefined);
    return run;
  }

  release(bots: Bot[]): void {
    for (const b of bots) this.busy.delete(b.name);
  }

  private async take(count: number): Promise<Bot[]> {
    const candidates = this.names.filter((n) => !this.busy.has(n)).map((n) => ({ n, k: this.random() })).sort((a, b) => a.k - b.k).map((x) => x.n);
    const got: Bot[] = [];
    try {
      for (const name of candidates) {
        if (got.length === count) break;
        const bot = await this.login(name);
        if (!bot) continue; // busy elsewhere, or the name is held by someone whose token is lost: leave it alone
        this.busy.add(name);
        got.push(bot);
      }
    } catch (e) {
      this.release(got);
      throw e;
    }
    if (got.length < count) {
      this.release(got);
      throw new Error(`Only ${got.length} demo bot names are free (need ${count}). Wait for a demo game to finish.`);
    }
    return got;
  }

  /** The saved login if the engine still accepts it, else a fresh registration. Null if the bot cannot be used now: it is still in a game, or its name is taken and the token is lost. */
  private async login(name: string): Promise<Bot | null> {
    const saved = read(this.file)[this.engineUrl]?.[name];
    if (saved) {
      const client = new EngineClient(this.engineUrl, saved.token);
      try {
        // A bot left in an unfinished game (the demo server was restarted mid-game) cannot join another until the engine ends it.
        if ((await client.me()).activeGameId !== null) return null;
        return { name, ...saved, client };
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 401) throw e; // only "token not accepted" means start again
      }
    }
    const client = new EngineClient(this.engineUrl);
    try {
      const r = await client.register(name);
      this.save(name, { playerId: r.playerId, token: r.token });
      return { name, playerId: r.playerId, token: r.token, client };
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.code === 'NAME_TAKEN') return null;
      throw e;
    }
  }

  private save(name: string, login: BotLogin): void {
    const all = read(this.file);
    (all[this.engineUrl] ??= {})[name] = login;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(all, null, 2), { encoding: 'utf8', mode: 0o600 });
  }
}
