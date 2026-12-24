import { describe, expect, it } from 'vitest';
import { applyAction, availableActions, seededRandom, type Action, type GameState } from '../../src/engine/index.js';
import { BOARD } from '../../src/engine/data/board.js';
import { CARDS_BY_ID, CHANCE_CARDS, COMMUNITY_CHEST_CARDS } from '../../src/engine/data/cards.js';
import { fixedDice, setPlayer, setProperty, stackDeck, startedGameN } from '../helpers.js';

/** Where to start and what to roll so the player lands on each card space (never a doubles roll). */
const ROUTE: Record<number, { from: number; dice: [number, number] }> = {
  7: { from: 0, dice: [3, 4] },
  22: { from: 18, dice: [1, 3] },
  36: { from: 31, dice: [2, 3] },
  17: { from: 12, dice: [2, 3] },
  33: { from: 28, dice: [2, 3] },
};

interface PlayOptions {
  players?: number;
  /** Adjust the game before the roll (cash, properties...). */
  setup?: (state: GameState, ids: string[]) => GameState;
  /** Extra dice values, consumed after the roll (e.g. the utility card's own throw). */
  extraDice?: number[];
  dice?: [number, number];
  from?: number;
}

/** Ann lands on a card space with `cardId` on top of its deck, and the roll is resolved. */
function play(cardId: string, at: keyof typeof ROUTE, opts: PlayOptions = {}) {
  const { state: base, ids } = startedGameN(opts.players ?? 2);
  const ann = ids[0]!;
  const route = ROUTE[at]!;
  const deck = CARDS_BY_ID.get(cardId)!.deck;
  let state = stackDeck(base, deck, [cardId]);
  state = setPlayer(state, ann, { position: opts.from ?? route.from });
  state = opts.setup ? opts.setup(state, ids) : state;
  const dice = opts.dice ?? route.dice;
  const result = applyAction(state, ann, { type: 'roll_dice' }, fixedDice(...dice, ...(opts.extraDice ?? [])));
  return { ...result, ids, ann, before: state };
}

const player = (s: GameState, id: string) => s.players.find((p) => p.id === id)!;
const prop = (s: GameState, i: number) => s.properties.find((p) => p.spaceIndex === i)!;
const types = (events: { type: string }[]) => events.map((e) => e.type);
const act = (s: GameState, id: string, a: Action, dice: number[] = []) => applyAction(s, id, a, fixedDice(...dice));

describe('card data', () => {
  it('has 16 cards per deck with unique ids and one Get Out of Jail Free each', () => {
    expect(CHANCE_CARDS).toHaveLength(16);
    expect(COMMUNITY_CHEST_CARDS).toHaveLength(16);
    expect(new Set([...CHANCE_CARDS, ...COMMUNITY_CHEST_CARDS].map((c) => c.id)).size).toBe(32);
    for (const deck of [CHANCE_CARDS, COMMUNITY_CHEST_CARDS]) {
      expect(deck.filter((c) => c.effect.kind === 'get_out_of_jail_free')).toHaveLength(1);
    }
  });

  it('only moves players to real spaces', () => {
    for (const card of [...CHANCE_CARDS, ...COMMUNITY_CHEST_CARDS]) {
      if (card.effect.kind === 'move_to') expect(BOARD[card.effect.space]).toBeDefined();
    }
  });
});

describe('decks', () => {
  it('shuffles at the start of a game, deterministically for a given seed', () => {
    const order = (seed: number) => startedGameN(2, {}, seededRandom(seed)).state.decks.chance.drawPile;
    expect(order(5)).toEqual(order(5));
    expect(order(5)).not.toEqual(order(6));
    expect([...order(5)].sort()).toEqual(CHANCE_CARDS.map((c) => c.id).sort());
  });

  it('draws the top card, reports it, and puts it at the bottom', () => {
    const r = play('chance_dividend', 7);
    expect(r.events.find((e) => e.type === 'card_drawn')).toMatchObject({ deck: 'chance', cardId: 'chance_dividend' });
    const pile = r.state.decks.chance.drawPile;
    expect(pile).toHaveLength(16);
    expect(pile.at(-1)).toBe('chance_dividend');
    expect(pile[0]).not.toBe('chance_dividend');
  });
});

describe('movement cards', () => {
  it('advances to Boardwalk without passing Go', () => {
    const r = play('chance_boardwalk', 7);
    expect(player(r.state, r.ann)).toMatchObject({ position: 39, cash: 1500 });
    expect(r.state.phase).toBe('awaiting_buy_decision');
  });

  it('advances to Go and collects $200', () => {
    const r = play('chance_go', 36);
    expect(player(r.state, r.ann)).toMatchObject({ position: 0, cash: 1700 });
    expect(r.state.phase).toBe('awaiting_end_turn');
  });

  it('collects $200 only when the move passes Go', () => {
    const staying = play('chance_illinois', 7);
    expect(player(staying.state, staying.ann)).toMatchObject({ position: 24, cash: 1500 });
    const passing = play('chance_illinois', 36);
    expect(player(passing.state, passing.ann)).toMatchObject({ position: 24, cash: 1700 });
    const stCharles = play('chance_st_charles', 22);
    expect(player(stCharles.state, stCharles.ann)).toMatchObject({ position: 11, cash: 1700 });
    const reading = play('chance_reading', 36);
    expect(player(reading.state, reading.ann)).toMatchObject({ position: 5, cash: 1700 });
  });

  it('goes to the nearest railroad, which may be bought if unowned', () => {
    const near = play('chance_railroad_a', 7);
    expect(player(near.state, near.ann).position).toBe(15);
    const r = play('chance_railroad_a', 22);
    expect(player(r.state, r.ann).position).toBe(25);
    expect(r.state.phase).toBe('awaiting_buy_decision');
    const wrap = play('chance_railroad_b', 36);
    expect(player(wrap.state, wrap.ann)).toMatchObject({ position: 5, cash: 1700 });
  });

  it('pays double rent on an owned railroad', () => {
    const r = play('chance_railroad_a', 7, { setup: (s, [, bob]) => setProperty(s, 15, { ownerId: bob }) });
    const bob = r.ids[1]!;
    expect(player(r.state, r.ann).cash).toBe(1450); // $25 x 2
    expect(player(r.state, bob).cash).toBe(1550);
    expect(r.state.phase).toBe('awaiting_end_turn');
  });

  it('doubles the rent that already scales with railroads owned', () => {
    const r = play('chance_railroad_a', 7, {
      setup: (s, [, bob]) => setProperty(setProperty(s, 15, { ownerId: bob }), 25, { ownerId: bob }),
    });
    expect(player(r.state, r.ann).cash).toBe(1400); // $50 for two railroads, doubled
  });

  it('goes to the nearest utility and pays 10x a fresh throw if owned', () => {
    const r = play('chance_utility', 7, { setup: (s, [, bob]) => setProperty(s, 12, { ownerId: bob }), extraDice: [3, 4] });
    expect(player(r.state, r.ann)).toMatchObject({ position: 12, cash: 1430 });
    expect(r.events.find((e) => e.type === 'card_dice_rolled')).toMatchObject({ dice: [3, 4] });
    const unowned = play('chance_utility', 22);
    expect(player(unowned.state, unowned.ann).position).toBe(28);
    expect(unowned.state.phase).toBe('awaiting_buy_decision');
    const wrap = play('chance_utility', 36);
    expect(player(wrap.state, wrap.ann)).toMatchObject({ position: 12, cash: 1700 });
  });

  it('goes back three spaces onto whatever is there, without passing Go', () => {
    const tax = play('chance_back_three', 7);
    expect(player(tax.state, tax.ann)).toMatchObject({ position: 4, cash: 1300 }); // Income Tax
    const street = play('chance_back_three', 22);
    expect(player(street.state, street.ann).position).toBe(19);
    expect(street.state.phase).toBe('awaiting_buy_decision');
  });

  it('chains into another card when going back lands on Community Chest', () => {
    const r = play('chance_back_three', 36, { setup: (s) => stackDeck(s, 'community_chest', ['chest_tax_refund']) });
    expect(player(r.state, r.ann)).toMatchObject({ position: 33, cash: 1520 });
    expect(types(r.events).filter((t) => t === 'card_drawn')).toHaveLength(2);
    expect(r.state.phase).toBe('awaiting_end_turn');
  });
});

describe('jail cards', () => {
  it.each([['chance_go_to_jail', 7], ['chest_go_to_jail', 17]] as const)('%s sends the player to jail without Go', (card, at) => {
    const r = play(card, at);
    expect(player(r.state, r.ann)).toMatchObject({ position: 10, inJail: true, cash: 1500 });
    expect(r.state.phase).toBe('awaiting_end_turn');
    expect(r.events.find((e) => e.type === 'sent_to_jail')).toMatchObject({ reason: 'card' });
  });

  it('forfeits the extra roll from doubles', () => {
    const r = play('chance_go_to_jail', 7, { from: 1, dice: [3, 3] });
    expect(r.state.extraRoll).toBe(false);
    expect(r.state.phase).toBe('awaiting_end_turn');
  });

  it('Get Out of Jail Free is kept by the player and removed from the deck', () => {
    const r = play('chance_jail_free', 7);
    expect(player(r.state, r.ann).getOutOfJailCards).toBe(1);
    expect(r.state.decks.chance).toMatchObject({ jailCardHolder: r.ann });
    expect(r.state.decks.chance.drawPile).toHaveLength(15);
    expect(r.state.decks.chance.drawPile).not.toContain('chance_jail_free');
    expect(types(r.events)).toContain('jail_card_received');
  });

  it('using the card returns it to the bottom of its deck', () => {
    const got = play('chest_jail_free', 17);
    const jailed = setPlayer(got.state, got.ann, { inJail: true, position: 10 });
    const ready = { ...jailed, phase: 'awaiting_roll' as const };
    expect(availableActions(ready, got.ann)).toContain('use_jail_card');
    const used = act(ready, got.ann, { type: 'use_jail_card' });
    expect(player(used.state, got.ann)).toMatchObject({ inJail: false, getOutOfJailCards: 0 });
    expect(used.state.decks.community_chest.jailCardHolder).toBeNull();
    expect(used.state.decks.community_chest.drawPile.at(-1)).toBe('chest_jail_free');
    expect(used.state.decks.community_chest.drawPile).toHaveLength(16);
  });
});

describe('money cards', () => {
  it.each([
    ['chance_dividend', 7, 50],
    ['chance_building_loan', 7, 150],
    ['chest_bank_error', 17, 200],
    ['chest_inheritance', 17, 100],
  ] as const)('%s pays the player $%i from the bank', (card, at, amount) => {
    const r = play(card, at);
    expect(player(r.state, r.ann).cash).toBe(1500 + amount);
    expect(r.state.phase).toBe('awaiting_end_turn');
  });

  it.each([
    ['chance_speeding', 7, 15],
    ['chest_doctor', 17, 50],
    ['chest_hospital', 17, 100],
  ] as const)('%s charges the player $%i', (card, at, amount) => {
    const r = play(card, at);
    expect(player(r.state, r.ann).cash).toBe(1500 - amount);
    expect(types(r.events)).toContain('cash_paid');
  });

  it('puts the game into debt when the player cannot afford a fee, then resumes', () => {
    const r = play('chance_speeding', 7, { from: 1, dice: [3, 3], setup: (s, [ann]) => setPlayer(s, ann!, { cash: 10 }) });
    expect(r.state.phase).toBe('resolving_debt');
    expect(r.state.debts[0]).toMatchObject({ kind: 'card', amount: 15, creditorId: null });
    const funded = setPlayer(r.state, r.ann, { cash: 20 });
    const paid = act(funded, r.ann, { type: 'pay_debt' });
    expect(player(paid.state, r.ann).cash).toBe(5);
    expect(paid.state.phase).toBe('awaiting_roll'); // the doubles roll still earns another turn
  });

  it('charges repairs per house and per hotel', () => {
    const owned = (s: GameState, [ann]: string[]) =>
      setProperty(setProperty(setProperty(setProperty(s, 1, { ownerId: ann!, buildings: 5 }), 3, { ownerId: ann!, buildings: 2 }), 6, { ownerId: ann! }), 6, { buildings: 0 });
    const chance = play('chance_repairs', 7, { setup: owned });
    expect(player(chance.state, chance.ann).cash).toBe(1500 - (2 * 25 + 100));
    const chest = play('chest_street_repairs', 17, { setup: owned });
    expect(player(chest.state, chest.ann).cash).toBe(1500 - (2 * 40 + 115));
  });

  it('charges nothing for repairs when the player has no buildings', () => {
    const r = play('chance_repairs', 7);
    expect(player(r.state, r.ann).cash).toBe(1500);
    expect(types(r.events)).not.toContain('cash_paid');
  });
});

describe('cards involving other players', () => {
  it('makes a player who cannot cover a birthday gift owe the full $10, not just what they hold', () => {
    const r = play('chest_birthday', 17, { players: 3, setup: (s, ids) => setPlayer(s, ids[2]!, { cash: 4 }) });
    const [ann, bob, cy] = r.ids as [string, string, string];
    expect(r.state.phase).toBe('resolving_debt');
    expect(r.state.debts).toMatchObject([{ debtorId: cy, creditorId: ann, amount: 10, kind: 'collect_each' }]);
    expect(player(r.state, bob).cash).toBe(1490);
    expect(availableActions(r.state, cy)).toEqual(expect.arrayContaining(['declare_bankruptcy']));
    expect(availableActions(r.state, cy)).not.toContain('pay_debt');
    // Going bankrupt hands what little they have to the collector.
    const gone = act(r.state, cy, { type: 'declare_bankruptcy' });
    expect(player(gone.state, ann).cash).toBe(1500 + 10 + 4);
  });

  it('lets the poor player raise the money and pay the birthday gift in full', () => {
    const r = play('chest_birthday', 17, {
      players: 3,
      setup: (s, ids) => setProperty(setPlayer(s, ids[2]!, { cash: 4 }), 1, { ownerId: ids[2]! }),
    });
    const [ann, , cy] = r.ids as [string, string, string];
    const raised = act(r.state, cy, { type: 'mortgage_property', spaceIndex: 1 }).state; // +30
    const paid = act(raised, cy, { type: 'pay_debt' }).state;
    expect(player(paid, cy).cash).toBe(24);
    expect(player(paid, ann).cash).toBe(1520);
    expect(paid.debts).toEqual([]);
    expect(paid.phase).not.toBe('resolving_debt');
  });

  it('pays each player when elected chairman', () => {
    const r = play('chance_chairman', 7, { players: 3 });
    const [ann, bob, cy] = r.ids as [string, string, string];
    expect(player(r.state, ann).cash).toBe(1400);
    expect(player(r.state, bob).cash).toBe(1550);
    expect(player(r.state, cy).cash).toBe(1550);
  });

  it('splits an unaffordable chairman payment between the players once it can be paid', () => {
    const r = play('chance_chairman', 7, { players: 3, setup: (s, ids) => setPlayer(s, ids[0]!, { cash: 60 }) });
    const [ann, bob, cy] = r.ids as [string, string, string];
    expect(r.state.debts[0]).toMatchObject({ amount: 100, payees: [bob, cy], creditorId: null });
    const paid = act(setPlayer(r.state, ann, { cash: 120 }), ann, { type: 'pay_debt' });
    expect(player(paid.state, ann).cash).toBe(20);
    expect(player(paid.state, bob).cash).toBe(1550);
    expect(player(paid.state, cy).cash).toBe(1550);
    expect(paid.state.phase).toBe('awaiting_end_turn');
  });

  it('shares a bankrupt chairman\'s cash equally between the players owed', () => {
    const r = play('chance_chairman', 7, { players: 3, setup: (s, ids) => setPlayer(s, ids[0]!, { cash: 60 }) });
    const gone = act(r.state, r.ann, { type: 'declare_bankruptcy' });
    expect(gone.events.find((e) => e.type === 'player_bankrupt')).toMatchObject({ creditorId: null });
    expect(player(gone.state, r.ids[1]!).cash).toBe(1530);
    expect(player(gone.state, r.ids[2]!).cash).toBe(1530);
  });
});

describe('Get Out of Jail Free and bankruptcy', () => {
  it('passes the card to a player creditor', () => {
    const got = play('chance_jail_free', 7, { players: 3 });
    const [ann, bob] = got.ids as [string, string, string];
    let s = setPlayer({ ...got.state, phase: 'awaiting_roll' as const }, ann, { position: 36, cash: 0 });
    s = setProperty(s, 39, { ownerId: bob });
    const debt = act(s, ann, { type: 'roll_dice' }, [1, 2]).state; // Boardwalk rent, can't pay
    expect(debt.phase).toBe('resolving_debt');
    const after = act(debt, ann, { type: 'declare_bankruptcy' }).state;
    expect(after.decks.chance.jailCardHolder).toBe(bob);
    expect(player(after, bob).getOutOfJailCards).toBe(1);
  });

  it('returns the card to its deck when the bank is owed', () => {
    const got = play('chance_jail_free', 7, { players: 3 });
    const ann = got.ann;
    let s = setPlayer({ ...got.state, phase: 'awaiting_roll' as const }, ann, { position: 2, cash: 0 });
    s = act(s, ann, { type: 'roll_dice' }, [1, 1]).state; // doubles onto Income Tax, can't pay
    expect(s.phase).toBe('resolving_debt');
    const after = act(s, ann, { type: 'declare_bankruptcy' }).state;
    expect(after.decks.chance.jailCardHolder).toBeNull();
    expect(after.decks.chance.drawPile.at(-1)).toBe('chance_jail_free');
    expect(after.decks.chance.drawPile).toHaveLength(16);
  });
});
