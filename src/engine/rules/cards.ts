import { BOARD, type Space } from '../data/board.js';
import { CARDS_BY_ID, type Card } from '../data/cards.js';
import { BOARD_SIZE } from '../data/options.js';
import type { RandomSource } from '../random.js';
import { charge, chargeEach, getPlayer, updatePlayer } from '../state.js';
import type { ActionResult, DeckName, GameEvent, GameState, PlayerId } from '../types.js';
import { sendToJail } from './jail.js';
import { moveForward } from './movement.js';
import { nextPhase } from './phase.js';

/** How a card changes the rent owed on the space the player is moved to. */
export interface LandingOverride {
  /** Multiplies railroad rent (the "nearest railroad" cards pay double). */
  railroadRentMultiplier?: number;
  /** Utility rent becomes 10x a fresh dice throw (the "nearest utility" card). */
  utilityTenTimesThrow?: boolean;
}

/** Resolves the space the player is standing on. Supplied by landing.ts to avoid a circular import. */
export type LandFn = (state: GameState, override?: LandingOverride) => ActionResult;

/** Takes the top card. It goes to the bottom, unless it is a Get Out of Jail Free the player keeps. */
function takeTopCard(state: GameState, deck: DeckName): { state: GameState; card: Card } {
  const [id, ...rest] = state.decks[deck].drawPile;
  const card = id ? CARDS_BY_ID.get(id) : undefined;
  if (!id || !card) throw new Error(`The ${deck} deck is empty`); // unreachable: only one card ever leaves a deck
  const keeps = card.effect.kind === 'get_out_of_jail_free';
  const drawPile = keeps ? rest : [...rest, id];
  return { state: { ...state, decks: { ...state.decks, [deck]: { ...state.decks[deck], drawPile } } }, card };
}

/** Draws a card for the current player and applies it, leaving the game in the right phase. */
export function drawAndApplyCard(state: GameState, deck: DeckName, random: RandomSource, land: LandFn): ActionResult {
  const player = state.players[state.currentPlayerIndex]!;
  const taken = takeTopCard(state, deck);
  const events: GameEvent[] = [{ type: 'card_drawn', playerId: player.id, deck, cardId: taken.card.id, text: taken.card.text }];
  const applied = applyEffect(taken.state, player.id, taken.card, random, land);
  return { state: applied.state, events: [...events, ...applied.events] };
}

const finish = (state: GameState, events: GameEvent[]): ActionResult => ({
  state: { ...state, phase: nextPhase(state) },
  events,
});

function stepsTo(from: number, to: number): number {
  const steps = (to - from + BOARD_SIZE) % BOARD_SIZE;
  return steps === 0 ? BOARD_SIZE : steps;
}

function nearest(from: number, kind: Space['kind']): number {
  for (let i = 1; i <= BOARD_SIZE; i++) {
    const index = (from + i) % BOARD_SIZE;
    if (BOARD[index]!.kind === kind) return index;
  }
  throw new Error(`No ${kind} on the board`);
}

function buildingCounts(state: GameState, playerId: PlayerId): { houses: number; hotels: number } {
  let houses = 0;
  let hotels = 0;
  for (const p of state.properties) {
    if (p.ownerId !== playerId) continue;
    if (p.buildings === 5) hotels++;
    else houses += p.buildings;
  }
  return { houses, hotels };
}

function applyEffect(state: GameState, playerId: PlayerId, card: Card, random: RandomSource, land: LandFn): ActionResult {
  const effect = card.effect;
  const player = getPlayer(state, playerId);

  switch (effect.kind) {
    case 'move_to': {
      const moved = moveForward(state, playerId, stepsTo(player.position, effect.space));
      const landed = land(moved.state);
      return { state: landed.state, events: [...moved.events, ...landed.events] };
    }

    case 'move_nearest': {
      const target = nearest(player.position, effect.target);
      const moved = moveForward(state, playerId, stepsTo(player.position, target));
      const override: LandingOverride =
        effect.target === 'railroad' ? { railroadRentMultiplier: 2 } : { utilityTenTimesThrow: true };
      const landed = land(moved.state, override);
      return { state: landed.state, events: [...moved.events, ...landed.events] };
    }

    case 'move_back': {
      // Moving backwards never passes Go. The new space is resolved normally (it can be another card).
      const to = (player.position - effect.steps + BOARD_SIZE) % BOARD_SIZE;
      const moved = updatePlayer(state, playerId, (p) => ({ ...p, position: to }));
      const landed = land(moved);
      return { state: landed.state, events: [{ type: 'player_moved', playerId, from: player.position, to }, ...landed.events] };
    }

    case 'go_to_jail': {
      const jailed = sendToJail(state, playerId, 'card');
      return { state: { ...jailed.state, phase: 'awaiting_end_turn' }, events: jailed.events };
    }

    case 'collect': {
      const next = updatePlayer(state, playerId, (p) => ({ ...p, cash: p.cash + effect.amount }));
      return finish(next, [{ type: 'cash_received', playerId, amount: effect.amount, fromId: null, reason: card.text }]);
    }

    case 'pay':
      return payBank(state, playerId, effect.amount, card);

    case 'repairs': {
      const { houses, hotels } = buildingCounts(state, playerId);
      const total = houses * effect.perHouse + hotels * effect.perHotel;
      return total === 0 ? finish(state, []) : payBank(state, playerId, total, card);
    }

    case 'collect_from_each': {
      // Each other player pays the drawer. Anyone who can't afford it owes a debt, and play waits
      // until they have raised the money (or gone bankrupt to the drawer).
      let next = state;
      const events: GameEvent[] = [];
      for (const other of state.players) {
        if (other.id === playerId || other.bankrupt) continue;
        const paid = charge(next, other.id, playerId, effect.amount, card.text, 'collect_each');
        next = paid.state;
        events.push(...paid.events);
        if (paid.paid) events.push({ type: 'cash_received', playerId, amount: effect.amount, fromId: other.id, reason: card.text });
      }
      return next.debts.length > state.debts.length ? { state: next, events } : finish(next, events);
    }

    case 'pay_each': {
      const payees = state.players.filter((p) => p.id !== playerId && !p.bankrupt).map((p) => p.id);
      const paid = chargeEach(state, playerId, payees, effect.amount, card.text);
      if (!paid.paid) return { state: paid.state, events: paid.events };
      return finish(paid.state, [{ type: 'cash_paid', playerId, amount: effect.amount * payees.length, toIds: payees, reason: card.text }]);
    }

    case 'get_out_of_jail_free': {
      const next = updatePlayer(state, playerId, (p) => ({ ...p, getOutOfJailCards: p.getOutOfJailCards + 1 }));
      const decks = { ...next.decks, [card.deck]: { ...next.decks[card.deck], jailCardHolder: playerId } };
      return finish({ ...next, decks }, [{ type: 'jail_card_received', playerId, deck: card.deck }]);
    }
  }
}

function payBank(state: GameState, playerId: PlayerId, amount: number, card: Card): ActionResult {
  const paid = charge(state, playerId, null, amount, card.text, 'card');
  if (!paid.paid) return { state: paid.state, events: paid.events };
  return finish(paid.state, [{ type: 'cash_paid', playerId, amount, toIds: [], reason: card.text }]);
}
