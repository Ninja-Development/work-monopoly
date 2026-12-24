import { BOARD, isOwnable } from '../data/board.js';
import type { RandomSource } from '../random.js';
import { currentPlayer, charge, getProperty } from '../state.js';
import type { ActionResult, GameEvent, GameState } from '../types.js';
import { startAuction } from './auction.js';
import { drawAndApplyCard, type LandingOverride } from './cards.js';
import { sendToJail } from './jail.js';
import { nextPhase } from './phase.js';
import { calculateRent } from './rent.js';

/**
 * Applies the effect of the space the current player is standing on.
 * Leaves the game in 'awaiting_buy_decision', 'auction', 'resolving_debt', or the next normal phase.
 * `override` is set when a card moved the player here and changes the rent owed.
 */
export function resolveLanding(
  state: GameState,
  diceTotal: number,
  random: RandomSource,
  override: LandingOverride = {},
): ActionResult {
  const player = currentPlayer(state);
  const space = BOARD[player.position]!;
  const events: GameEvent[] = [];
  let next = state;

  const finish = (s: GameState): ActionResult => ({ state: { ...s, phase: nextPhase(s) }, events });

  switch (space.kind) {
    case 'go':
    case 'jail':
      return finish(next);

    case 'chance':
    case 'community_chest': {
      // A card can move the player again, so landing is resolved recursively (e.g. Go Back 3 onto a Chest).
      const land = (s: GameState, o?: LandingOverride) => resolveLanding(s, diceTotal, random, o);
      const drawn = drawAndApplyCard(next, space.kind, random, land);
      return { state: drawn.state, events: [...events, ...drawn.events] };
    }

    case 'free_parking': {
      if (next.options.freeParkingJackpot && next.freeParkingPot > 0) {
        const amount = next.freeParkingPot;
        next = {
          ...next,
          freeParkingPot: 0,
          players: next.players.map((p) => (p.id === player.id ? { ...p, cash: p.cash + amount } : p)),
        };
        events.push({ type: 'free_parking_collected', playerId: player.id, amount });
      }
      return finish(next);
    }

    case 'go_to_jail': {
      const jailed = sendToJail(next, player.id, 'go_to_jail_space');
      events.push(...jailed.events);
      return { state: { ...jailed.state, phase: 'awaiting_end_turn' }, events };
    }

    case 'tax': {
      const paid = charge(next, player.id, null, space.amount, space.name, 'tax', space.index);
      events.push(...paid.events);
      if (!paid.paid) return { state: paid.state, events };
      next = paid.state;
      if (next.options.freeParkingJackpot) next = { ...next, freeParkingPot: next.freeParkingPot + space.amount };
      events.push({ type: 'tax_paid', playerId: player.id, spaceIndex: space.index, amount: space.amount });
      return finish(next);
    }

    default: {
      if (!isOwnable(space)) return finish(next);
      const prop = getProperty(next, space.index);
      if (!prop?.ownerId) {
        // Can't afford it: there is no decision to make, so it goes straight to auction.
        if (player.cash < space.price) {
          if (!next.options.auctionsEnabled) return finish(next);
          const started = startAuction(next, space.index);
          return { state: started.state, events: [...events, ...started.events] };
        }
        return { state: { ...next, phase: 'awaiting_buy_decision' }, events };
      }
      if (prop.ownerId === player.id || prop.mortgaged) return finish(next);

      let rent = calculateRent(next, space, diceTotal);
      if (space.kind === 'railroad' && override.railroadRentMultiplier) rent *= override.railroadRentMultiplier;
      if (space.kind === 'utility' && override.utilityTenTimesThrow) {
        const dice: [number, number] = [random.int(1, 6), random.int(1, 6)];
        events.push({ type: 'card_dice_rolled', playerId: player.id, dice });
        rent = 10 * (dice[0] + dice[1]);
      }
      const paid = charge(next, player.id, prop.ownerId, rent, `rent for ${space.name}`, 'rent', space.index);
      events.push(...paid.events);
      if (!paid.paid) return { state: paid.state, events };
      events.push({ type: 'rent_paid', fromId: player.id, toId: prop.ownerId, spaceIndex: space.index, amount: rent });
      return finish(paid.state);
    }
  }
}
