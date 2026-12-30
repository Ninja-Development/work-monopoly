import { describe, expect, it } from 'vitest';
import { parseRoute } from '../src/route';

describe('parseRoute', () => {
  it('reads a game from the address', () => {
    expect(parseRoute('#/game/abc-123')).toEqual({ page: 'game', id: 'abc-123' });
    expect(parseRoute('#/game/a%20b')).toEqual({ page: 'game', id: 'a b' });
  });
  it('shows the game page with nothing chosen for an empty or unknown address', () => {
    expect(parseRoute('')).toEqual({ page: 'game', id: null });
    expect(parseRoute('#/')).toEqual({ page: 'game', id: null });
    expect(parseRoute('#/nonsense')).toEqual({ page: 'game', id: null });
  });
  it('reads the docs, and the section within them', () => {
    expect(parseRoute('#/docs')).toEqual({ page: 'docs', anchor: null });
    expect(parseRoute('#/docs/post-games-id-actions-roll')).toEqual({ page: 'docs', anchor: 'post-games-id-actions-roll' });
    expect(parseRoute('#/docs/model-GameState')).toEqual({ page: 'docs', anchor: 'model-GameState' });
  });
  it('does not mistake another word for the docs', () => {
    expect(parseRoute('#/docsx')).toEqual({ page: 'game', id: null });
  });
});
