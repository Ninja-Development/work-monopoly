import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GameList, pickRandom } from '../src/GameList';
import type { GameSummary } from '../src/types';
import type { LiveGames } from '../src/useLiveGames';

const game = (id: string, names: string[], extra: Partial<GameSummary> = {}): GameSummary => ({
  id, phase: 'awaiting_roll', currentPlayerId: `${id}-0`, eventSeq: 10, sandbox: false,
  players: names.map((name, i) => ({ id: `${id}-${i}`, name, token: ['dog', 'car', 'hat', 'boot'][i]!, cash: 1500, bankrupt: false, left: false })),
  ...extra,
});
const live = (games: GameSummary[], extra: Partial<LiveGames> = {}): LiveGames => ({ games, total: games.length, loaded: true, error: null, ...extra });
const render = (l: LiveGames, selected: string | null = null) => renderToStaticMarkup(<GameList live={l} selected={selected} onSelect={() => undefined} />);

describe('pickRandom', () => {
  const games = [game('a', ['x', 'y']), game('b', ['x', 'y']), game('c', ['x', 'y'])];
  it('chooses by the random number, and never runs off the end', () => {
    expect(pickRandom(games, () => 0)?.id).toBe('a');
    expect(pickRandom(games, () => 0.5)?.id).toBe('b');
    expect(pickRandom(games, () => 0.9999)?.id).toBe('c');
    expect(pickRandom(games, () => 1)?.id).toBe('c');
  });
  it('chooses nothing when there is nothing', () => {
    expect(pickRandom([])).toBeNull();
  });
  it('reaches every game over many picks', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(pickRandom(games)!.id);
    expect(seen.size).toBe(3);
  });
});

describe('GameList', () => {
  it('lists each game with its players and whose turn it is', () => {
    const html = render(live([game('g1', ['Ann', 'Bob']), game('g2', ['Cy', 'Di', 'Ed'], { phase: 'auction' })]));
    expect(html).toContain('Ann · Bob');
    expect(html).toContain('Cy · Di · Ed');
    expect(html).toContain('Ann rolling');
    expect(html).toContain('3 playing');
    expect(html.match(/class="game-item/g)).toHaveLength(2);
  });
  it('marks the game being watched', () => {
    const html = render(live([game('g1', ['Ann', 'Bob']), game('g2', ['Cy', 'Di'])]), 'g2');
    expect(html.match(/game-item selected/g)).toHaveLength(1);
    expect(html).toMatch(/game-item selected"[^>]*aria-current="true"/);
  });
  it('does not count players who are out', () => {
    const g = game('g1', ['Ann', 'Bob', 'Cy']);
    g.players[1]!.bankrupt = true;
    g.players[2]!.left = true;
    expect(render(live([g]))).toContain('1 playing');
  });
  it('says so when nobody is playing, but not while it is still asking', () => {
    expect(render(live([]))).toContain('Nobody is playing right now');
    expect(render(live([], { loaded: false }))).not.toContain('Nobody is playing');
    expect(render(live([], { loaded: false }))).toContain('Looking for games');
  });
  it('shows a failed refresh without hiding the last list', () => {
    const html = render(live([game('g1', ['Ann', 'Bob'])], { error: { message: 'Cannot reach the engine. Is it running?', status: 0, code: 'NETWORK', name: 'ApiError' } }));
    expect(html).toContain('Cannot reach the engine');
    expect(html).toContain('Ann · Bob');
  });
});
