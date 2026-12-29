import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { InMemoryGameRepository } from '../../src/store/gameRepository.js';
import { SqliteGameRepository } from '../../src/store/sqliteGameRepository.js';
import { FAST, joinAs, newGame, registerPlayer, world, type Registered } from './helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'monopoly-live-'));
const opened: SqliteGameRepository[] = [];
afterAll(async () => {
  for (const r of opened) await r.close();
  rmSync(dir, { recursive: true, force: true });
});

type App = ReturnType<typeof world>['app'];
const list = async (app: App, who: Registered) => (await app.inject({ url: '/api/v1/games', headers: who.headers })).json();

const repos = {
  memory: () => new InMemoryGameRepository(),
  sqlite: () => {
    const repo = new SqliteGameRepository(join(dir, `${Math.random().toString(36).slice(2)}.db`));
    opened.push(repo);
    return repo;
  },
};

describe.each(Object.entries(repos))('listing games in progress (%s storage)', (_name, makeRepo) => {
  it('lists started games only: not rooms still waiting, not finished games', async () => {
    const w = world(makeRepo());
    const viewer = await registerPlayer(w.app);
    expect(await list(w.app, viewer)).toEqual({ games: [], total: 0 });

    const waiting = (await newGame(w.app, FAST)).state.id as string;
    await joinAs(w.app, waiting, 'Wanda', 'dog'); // alone in a room: not started

    const running = (await newGame(w.app, FAST)).state.id as string;
    await joinAs(w.app, running, 'Ann', 'dog');
    await joinAs(w.app, running, 'Bob', 'car'); // a full room starts at once

    const { games, total } = await list(w.app, viewer);
    expect(total).toBe(1);
    expect(games).toHaveLength(1);
    expect(games[0]).toMatchObject({
      id: running,
      phase: 'awaiting_roll',
      players: [
        { name: 'Ann', token: 'dog', cash: 1500, bankrupt: false, left: false },
        { name: 'Bob', token: 'car', cash: 1500, bankrupt: false, left: false },
      ],
    });
    expect(games[0].players.map((p: { id: string }) => p.id)).toContain(games[0].currentPlayerId);
    expect(games[0].eventSeq).toBeGreaterThan(0);
    expect(games[0]).not.toHaveProperty('decks');
  });

  it('lists the oldest first, and needs a registered player like everything else', async () => {
    const w = world(makeRepo());
    const viewer = await registerPlayer(w.app);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const id = (await newGame(w.app, FAST)).state.id as string;
      await joinAs(w.app, id, `A${i}`, 'dog');
      await joinAs(w.app, id, `B${i}`, 'car');
      ids.push(id);
    }
    expect((await list(w.app, viewer)).games.map((g: { id: string }) => g.id)).toEqual(ids);
    expect((await w.app.inject({ url: '/api/v1/games' })).statusCode).toBe(401);
  });

  it('drops a game once it is over', async () => {
    const w = world(makeRepo());
    const viewer = await registerPlayer(w.app);
    const id = (await newGame(w.app, FAST)).state.id as string;
    const ann = await joinAs(w.app, id, 'Ann', 'dog');
    await joinAs(w.app, id, 'Bob', 'car');
    expect((await list(w.app, viewer)).total).toBe(1);
    // Ann leaves a two-player game: Bob wins by default.
    const asked = (await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave`, headers: ann.headers })).json();
    await w.app.inject({ method: 'POST', url: `/api/v1/games/${id}/leave/confirm`, headers: ann.headers, payload: { confirmationCode: asked.confirmationCode } });
    expect(await list(w.app, viewer)).toEqual({ games: [], total: 0 });
  });
});
