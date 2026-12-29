import { addPlayer, applyAction, createGame, type DeckName, type GameState, type RandomSource } from '../src/engine/index.js';

/** Engine tests use manual-start tables with room for everyone; rooms' auto-start is tested separately. */
export const TABLE = { autoStart: false, maxPlayers: 8, rollOffForFirstTurn: false } as const;

/** Dice that return the given values in order (two per roll). */
export function fixedDice(...values: number[]): RandomSource {
  let i = 0;
  return {
    int: () => {
      const v = values[i++];
      if (v === undefined) throw new Error('fixedDice exhausted');
      return v;
    },
    shuffle: (items) => [...items],
  };
}

export function startedGame(options = {}) {
  const a = addPlayer(createGame({ ...TABLE, ...options }, 'test'), 'Ann', 'dog');
  const b = addPlayer(a.state, 'Bob', 'car');
  // fixedDice() shuffles as the identity, so the decks keep their data order and tests stay deterministic.
  const state = applyAction(b.state, a.player.id, { type: 'start_game' }, fixedDice()).state;
  return { state, ann: a.player.id, bob: b.player.id };
}

export function setPlayer(state: GameState, id: string, patch: Partial<GameState['players'][number]>): GameState {
  return { ...state, players: state.players.map((p) => (p.id === id ? { ...p, ...patch } : p)) };
}

export function setProperty(state: GameState, spaceIndex: number, patch: Partial<GameState['properties'][number]>): GameState {
  return { ...state, properties: state.properties.map((p) => (p.spaceIndex === spaceIndex ? { ...p, ...patch } : p)) };
}

/** A started game with `n` players (Ann goes first). */
export function startedGameN(n: number, options = {}, random: RandomSource = fixedDice()) {
  let state = createGame({ ...TABLE, ...options }, 'test');
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = addPlayer(state, `P${i}`, `t${i}`);
    state = r.state;
    ids.push(r.player.id);
  }
  state = applyAction(state, ids[0]!, { type: 'start_game' }, random).state;
  return { state, ids };
}

/** Puts the given cards on top of a deck, in order, so the next draws are known. */
export function stackDeck(state: GameState, deck: DeckName, cardIds: string[]): GameState {
  const pile = state.decks[deck].drawPile;
  return {
    ...state,
    decks: { ...state.decks, [deck]: { ...state.decks[deck], drawPile: [...cardIds, ...pile.filter((id) => !cardIds.includes(id))] } },
  };
}

/** Stacks a harmless Community Chest card ('collect $20') for tests that pass over space 2. */
export const quietChest = (state: GameState) => stackDeck(state, 'community_chest', ['chest_tax_refund']);
