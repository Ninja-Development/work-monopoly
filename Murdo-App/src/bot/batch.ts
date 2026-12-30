// Plays many practice games, taking turns between values of one strategy setting, so they can be compared.
import { z } from 'zod';
import { settingsSchema, type Settings } from '../settings.js';
import type { StatsDb } from '../stats/db.js';
import type { Store } from '../store.js';
import { ApiError } from './client.js';
import type { BotRunner } from './runner.js';

export const batchRequestSchema = z.object({
  setting: z.enum(['cashReserve', 'aggression', 'buildUpTo', 'trading', 'jail']),
  values: z.array(z.union([z.number(), z.boolean(), z.string()])).min(2).max(5),
  games: z.number().int().min(1).max(500),
  opponents: z.number().int().min(1).max(3),
});

export type BatchRequest = z.infer<typeof batchRequestSchema>;

/** A game still going after this many events is given up on: some never end. */
const MAX_EVENTS = 15_000;

export interface BatchProgress {
  running: boolean;
  done: number;
  total: number;
  error: string | null;
}

export class Batch {
  progress: BatchProgress = { running: false, done: 0, total: 0, error: null };
  private stopping = false;
  private finished: Promise<void> = Promise.resolve();

  constructor(
    private readonly runner: BotRunner,
    private readonly store: Store,
    private readonly stats: StatsDb,
  ) {}

  async start(request: BatchRequest): Promise<void> {
    if (this.progress.running || this.runner.running) {
      throw new ApiError(409, 'ALREADY_RUNNING', 'The bot is already playing. Stop it first.');
    }
    const variants = strategies(this.store.settings.strategy, request);
    // Claimed before the first await, so a second request cannot slip in.
    this.progress = { running: true, done: 0, total: request.games * variants.length, error: null };
    this.stopping = false;
    try {
      if ((await this.runner.lobby()).activeGameId) {
        throw new ApiError(409, 'ALREADY_IN_GAME', 'The bot is still in a game. Resume or leave it first.');
      }
    } catch (error) {
      this.progress.running = false;
      throw error;
    }
    const id = this.stats.beginBatch(request.setting, request.opponents, request.games);
    this.finished = this.run(id, request, variants)
      .catch((error: unknown) => {
        this.progress.error = error instanceof Error ? error.message : String(error);
      })
      .finally(() => (this.progress.running = false));
  }

  /** Ends the batch, discarding the game in progress. */
  async stop(): Promise<void> {
    this.stopping = true;
    await this.runner.abandon();
    await this.finished;
  }

  private async run(id: number, request: BatchRequest, variants: Variant[]): Promise<void> {
    for (let round = 0; round < request.games; round++) {
      // Taking turns means a batch stopped early still has a like-for-like comparison.
      for (const { label, strategy } of variants) {
        if (this.stopping) return;
        this.runner.start(
          { kind: 'practice', opponents: request.opponents },
          { strategy, moveDelayMs: 0, opponentDelayMs: 0 },
        );
        let gaveUp: string | null = null;
        while (this.runner.running) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          const state = this.runner.view?.state;
          if (state && state.eventSeq > MAX_EVENTS && state.phase !== 'finished') {
            gaveUp = state.id;
            await this.runner.abandon();
          }
        }
        if (this.stopping) return;
        if (this.runner.error) throw new Error(this.runner.error);
        const gameId = gaveUp ?? this.runner.view?.state.id;
        // Stopped by hand, without going through this batch.
        if (!gameId || (!gaveUp && this.runner.view?.state.phase !== 'finished' && !this.isOut())) return;
        this.stats.addBatchGame(id, gameId, label, !gaveUp);
        this.progress.done++;
      }
    }
  }

  private isOut(): boolean {
    return !!this.runner.view?.state.players.find((p) => p.id === this.runner.playerId)?.bankrupt;
  }
}

interface Variant {
  label: string;
  strategy: Settings['strategy'];
}

function strategies(base: Settings['strategy'], { setting, values }: BatchRequest): Variant[] {
  return [...new Set(values)].map((value) => {
    const parsed = settingsSchema.shape.strategy.safeParse({ ...base, [setting]: value });
    if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', `${value} is not a valid value for ${setting}`);
    return { label: String(value), strategy: parsed.data };
  });
}
