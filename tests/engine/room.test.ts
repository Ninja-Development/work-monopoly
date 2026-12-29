import { describe, expect, it } from 'vitest';
import { addPlayer, applyAction, availableActions, countdownDue, createGame, EngineError, startGame, updateCountdown, type GameState } from '../../src/engine/index.js';
import { fixedDice } from '../helpers.js';
import { seededRandom } from '../../src/engine/index.js';

const NOW = 1_000_000;
function room(count: number, options = {}): GameState {
  let s = createGame(options, 'room');
  for (let i = 0; i < count; i++) s = addPlayer(s, `P${i}`, `t${i}`).state;
  return s;
}

describe('room countdown rules', () => {
  it('waits, with no countdown, while only one player is in', () => {
    const r = updateCountdown(room(1), NOW, 'joined');
    expect(r).toEqual({ state: expect.objectContaining({ startsAt: null }), startNow: false });
  });

  it('starts a 30 second countdown when the second player joins', () => {
    const r = updateCountdown(room(2), NOW, 'joined');
    expect(r.startNow).toBe(false);
    expect(r.state.startsAt).toBe(NOW + 30_000);
  });

  it('restarts the full 30 seconds when a third player joins', () => {
    const second = updateCountdown(room(2), NOW, 'joined').state;
    const third = updateCountdown(addPlayer(second, 'P2', 't2').state, NOW + 20_000, 'joined');
    expect(third.state.startsAt).toBe(NOW + 50_000);
    expect(third.startNow).toBe(false);
  });

  it('starts immediately when the room is full', () => {
    expect(updateCountdown(room(4), NOW, 'joined').startNow).toBe(true);
    expect(updateCountdown(room(3, { maxPlayers: 3 }), NOW, 'joined').startNow).toBe(true);
  });

  it('can start as soon as the minimum is reached when the countdown is 0', () => {
    expect(updateCountdown(room(2, { startCountdownSeconds: 0 }), NOW, 'joined').startNow).toBe(true);
  });

  it('does not extend the wait when someone leaves, and cancels it below two players', () => {
    const running = { ...room(3), startsAt: NOW + 10_000 };
    const fewer = updateCountdown({ ...running, players: running.players.slice(0, 2) }, NOW + 5_000, 'left');
    expect(fewer.state.startsAt).toBe(NOW + 10_000);
    const alone = updateCountdown({ ...running, players: running.players.slice(0, 1) }, NOW + 5_000, 'left');
    expect(alone.state.startsAt).toBeNull();
    expect(alone.startNow).toBe(false);
  });

  it('does nothing for rooms that start by hand, or games already under way', () => {
    const manual = room(2, { autoStart: false });
    expect(updateCountdown(manual, NOW, 'joined')).toEqual({ state: manual, startNow: false });
    const started = startGame(room(2, { rollOffForFirstTurn: false }), fixedDice()).state;
    expect(updateCountdown(started, NOW, 'joined').startNow).toBe(false);
  });

  it('is due only once the deadline passes with enough players', () => {
    const s = { ...room(2), startsAt: NOW };
    expect(countdownDue(s, NOW - 1)).toBe(false);
    expect(countdownDue(s, NOW)).toBe(true);
    expect(countdownDue({ ...s, players: s.players.slice(0, 1) }, NOW)).toBe(false);
    expect(countdownDue({ ...s, startsAt: null }, NOW + 1e9)).toBe(false);
  });
});

describe('starting a room', () => {
  it('shuffles, clears the countdown and gives the first joiner the first turn', () => {
    const r = startGame({ ...room(3, { rollOffForFirstTurn: false }), startsAt: NOW }, fixedDice());
    expect(r.state).toMatchObject({ phase: 'awaiting_roll', startsAt: null, currentPlayerIndex: 0 });
    expect(r.events).toEqual([{ type: 'game_started' }]);
  });

  describe('the opening roll-off', () => {
    const seatOf = (r: ReturnType<typeof startGame>) => r.state.players[r.state.currentPlayerIndex]!.id;

    it('gives the first turn to the highest roller, whoever joined first', () => {
      const s = room(3);
      // P0 rolls 1+2, P1 rolls 6+5, P2 rolls 3+3
      const r = startGame(s, fixedDice(1, 2, 6, 5, 3, 3));
      expect(r.state.currentPlayerIndex).toBe(1);
      expect(r.events).toEqual([
        { type: 'game_started' },
        {
          type: 'turn_order_decided',
          firstPlayerId: s.players[1]!.id,
          rounds: [[
            { playerId: s.players[0]!.id, dice: [1, 2] },
            { playerId: s.players[1]!.id, dice: [6, 5] },
            { playerId: s.players[2]!.id, dice: [3, 3] },
          ]],
        },
      ]);
    });

    it('keeps the seating order: play goes round from the winner', () => {
      const s = startGame(room(3), fixedDice(1, 1, 1, 1, 6, 6)).state;
      expect(s.players.map((p) => p.name)).toEqual(['P0', 'P1', 'P2']);
      expect(s.currentPlayerIndex).toBe(2);
    });

    it('re-rolls a tie among only the tied players', () => {
      const s = room(3);
      // Round 1: P0 4+4, P1 2+2, P2 5+3 (a tie of 8 between P0 and P2). Round 2: P0 1+1, P2 2+1.
      const r = startGame(s, fixedDice(4, 4, 2, 2, 5, 3, 1, 1, 2, 1));
      expect(seatOf(r)).toBe(s.players[2]!.id);
      const event = r.events[1] as Extract<(typeof r.events)[number], { type: 'turn_order_decided' }>;
      expect(event.rounds).toHaveLength(2);
      expect(event.rounds[1]!.map((x) => x.playerId)).toEqual([s.players[0]!.id, s.players[2]!.id]);
    });

    it('is skipped, with no event, when the option is off: the first joiner goes first', () => {
      const r = startGame(room(3, { rollOffForFirstTurn: false }), fixedDice());
      expect(r.state.currentPlayerIndex).toBe(0);
      expect(r.events).toEqual([{ type: 'game_started' }]);
    });

    it('is fair: over many seeded games every seat goes first sometimes', () => {
      const firsts = [0, 0, 0, 0];
      for (let seed = 1; seed <= 400; seed++) firsts[startGame(room(4), seededRandom(seed)).state.currentPlayerIndex]!++;
      for (const n of firsts) expect(n).toBeGreaterThan(60);
    });
  });

  it('needs two players and a lobby', () => {
    expect(() => startGame(room(1))).toThrowError(EngineError);
    expect(() => startGame(startGame(room(2, { rollOffForFirstTurn: false }), fixedDice()).state)).toThrowError(/already started/);
  });

  it('cannot be started by hand in a room that starts itself', () => {
    const s = room(2);
    expect(availableActions(s, s.players[0]!.id)).toEqual(['leave_game']);
    expect(() => applyAction(s, s.players[0]!.id, { type: 'start_game' })).toThrowError();
    const manual = room(2, { autoStart: false });
    expect(availableActions(manual, manual.players[0]!.id)).toEqual(['start_game', 'leave_game']);
  });

  it('refuses players beyond the room size', () => {
    expect(() => addPlayer(room(4), 'P4', 't4')).toThrowError(/at most 4/);
    expect(() => addPlayer(room(2, { maxPlayers: 2 }), 'P2', 't2')).toThrowError(/at most 2/);
  });
});
