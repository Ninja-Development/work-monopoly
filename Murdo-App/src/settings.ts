import { z } from 'zod';

export const settingsSchema = z.object({
  engineUrl: z
    .url({ protocol: /^https?$/ })
    .transform((url) => url.replace(/\/+$/, '')),
  name: z.string().trim().min(1).max(40),
  piece: z.string().trim().min(1).max(20),
  opponentDelayMs: z.number().int().min(0).max(10_000),
  moveDelayMs: z.number().int().min(0).max(10_000),
  keepPlaying: z.boolean(),
  /** With keepPlaying: stop after this many games; 0 = no limit. */
  maxGames: z.number().int().min(0).max(10_000),
  strategy: z.object({
    cashReserve: z.number().int().min(0).max(5000),
    aggression: z.number().min(0.1).max(3),
    buildUpTo: z.number().int().min(0).max(5),
    trading: z.boolean(),
    jail: z.enum(['auto', 'leave', 'stay']),
  }),
});

export type Settings = z.infer<typeof settingsSchema>;

/** What the person asked the bot to play. Nothing is played without one. */
export const playRequestSchema = z.discriminatedUnion('kind', [
  /** A sandbox room against the engine's own bots. */
  z.object({ kind: z.literal('practice'), opponents: z.number().int().min(1).max(3) }),
  /** A new tournament room that waits for other players. */
  z.object({ kind: z.literal('create'), maxPlayers: z.number().int().min(2).max(4) }),
  /** The fullest open room, or a new one. */
  z.object({ kind: z.literal('quick') }),
  z.object({ kind: z.literal('join'), gameId: z.string().trim().min(1).max(100) }),
  /** The unfinished game the bot is already seated in. */
  z.object({ kind: z.literal('resume') }),
]);

export type PlayRequest = z.infer<typeof playRequestSchema>;

export const defaultSettings = (): Settings => ({
  engineUrl: process.env.ENGINE_URL ?? 'http://localhost:3000',
  name: process.env.BOT_NAME ?? 'Murdo',
  piece: 'dog',
  opponentDelayMs: 500,
  moveDelayMs: 700,
  keepPlaying: false,
  maxGames: 0,
  strategy: { cashReserve: 150, aggression: 1, buildUpTo: 5, trading: true, jail: 'auto' },
});
