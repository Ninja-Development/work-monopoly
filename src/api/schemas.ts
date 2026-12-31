import { z } from 'zod';
import { DEFAULT_OPTIONS } from '../engine/data/options.js';

/** Request schemas. Shared by the route handlers and the OpenAPI generator, so the spec cannot drift. */
export const createBody = z
  .object({
    startingCash: z.number().int().positive().optional(),
    freeParkingJackpot: z.boolean().optional(),
    auctionsEnabled: z.boolean().optional(),
    /** 2 to 4 players. Default 4. */
    maxPlayers: z.number().int().min(2).max(4).optional(),
    /** Seconds a bidder has to bid or pass before being passed automatically. 0 = no limit. Default 30. */
    auctionTurnSeconds: z.number().int().min(0).max(600).optional(),
    /** Seconds the player on the move has to roll, decide on a purchase or end their turn before the engine does it for them. 0 = no limit. Default 60. */
    turnSeconds: z.number().int().min(0).max(3600).optional(),
    /** Seconds a player in debt has to settle it before they are declared bankrupt. 0 = no limit. Default 120. */
    debtSeconds: z.number().int().min(0).max(3600).optional(),
    /** Seconds a trade proposal stays open before it lapses. 0 = until answered or withdrawn. Default 120. */
    tradeSeconds: z.number().int().min(0).max(3600).optional(),
    /** Remove a player the engine has had to act for this many times in a row. 0 = never. Default 6. */
    forfeitAfterTimeouts: z.number().int().min(0).max(100).optional(),
    /** Roll the dice at the start to decide who goes first (official rules). False: the first player to join goes first. Default true. */
    rollOffForFirstTurn: z.boolean().optional(),
    /** Seconds the room waits after a player joins before starting. 0 starts as soon as two have joined. Default 30. */
    startCountdownSeconds: z.number().int().min(0).max(600).optional(),
    /** A practice room to test a client against bots. Default false: a real (tournament) game. */
    sandbox: z.boolean().optional(),
    /** Bot seats in a sandbox room, 1 to maxPlayers - 1. Default: every seat but yours. Only with sandbox. */
    bots: z.number().int().min(1).max(7).optional(),
    /** Milliseconds a bot pauses before each action, 0 to 10000. Default 250. Only with sandbox. */
    botDelayMs: z.number().int().min(0).max(10_000).optional(),
  })
  .superRefine((o, ctx) => {
    if (o.bots !== undefined && !o.sandbox) ctx.addIssue({ code: 'custom', path: ['bots'], message: 'bots can only be asked for in a sandbox room (set sandbox: true)' });
    if (o.botDelayMs !== undefined && !o.sandbox) ctx.addIssue({ code: 'custom', path: ['botDelayMs'], message: 'botDelayMs only applies in a sandbox room (set sandbox: true)' });
    // The room must keep a seat for the person who created it
    if (o.bots !== undefined && o.bots > (o.maxPlayers ?? DEFAULT_OPTIONS.maxPlayers) - 1) ctx.addIssue({ code: 'custom', path: ['bots'], message: 'bots must leave a seat free for you: at most maxPlayers - 1' });
  })
  .default({});
// Characters that show nothing, or change how the text around them is shown.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u;
// The two hidden characters that are a normal part of an emoji.
const EMOJI_JOINERS = /(?<=\p{Extended_Pictographic}\p{Emoji_Modifier}?)\uFE0F|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic})/gu;
/** Alphabets with letters that look alike. */
const LOOKALIKE_SCRIPTS = [/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u];

/** Text other players will read: it must be what it looks like. */
const shown = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !HIDDEN.test(s.replace(EMOJI_JOINERS, '')), 'must not contain invisible or control characters')
    .refine((s) => /[\p{L}\p{N}\p{P}\p{S}]/u.test(s), 'must contain a visible character');

/** The only requirement to register is a name; uniqueness is checked by the store (case-insensitively). */
export const registerBody = z.object({
  name: shown(40)
    .refine((s) => LOOKALIKE_SCRIPTS.filter((script) => script.test(s.normalize('NFKC'))).length <= 1, 'must not mix Latin, Cyrillic and Greek letters'),
});
/** The player's name comes from their registration; the body only picks a board piece. */
export const joinBody = z.object({ piece: shown(20) });
/** Query for the leaderboard. */
export const leaderboardQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
  /** Which games count: real (tournament) games only, sandbox games only, or both. Default real. */
  scope: z.enum(['real', 'sandbox', 'all']).default('real'),
});

/** Query for the polling event feed. Query strings arrive as text, so numbers are coerced. */
export const eventsQuery = z.object({
  /** Return events with a sequence number above this. 0 = from the start. */
  after: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  /** If there is nothing new, wait up to this many seconds for the next event (long polling). */
  waitSeconds: z.coerce.number().int().min(0).max(30).default(0),
});
export const streamQuery = z.object({ after: z.coerce.number().int().min(0).optional() });
export const confirmLeaveBody = z.object({ confirmationCode: z.string().min(1) });
export const idParams = z.object({ id: z.string().min(1) });
export const bidBody = z.object({ amount: z.number().int().positive() });
export const spaceBody = z.object({ spaceIndex: z.number().int().min(0).max(39) });

export const assets = z
  .object({
    cash: z.number().int().min(0).default(0),
    properties: z.array(z.number().int().min(0).max(39)).default([]),
    jailCards: z.array(z.enum(['chance', 'community_chest'])).default([]),
  })
  .default({ cash: 0, properties: [], jailCards: [] });
export const spaceList = z.array(z.number().int().min(0).max(39)).default([]);
// `unmortgage`: mortgaged properties the proposer receives and lifts at once (paying the full lift cost rather than the 10% fee).
export const tradeBody = z.object({ toPlayerId: z.string().min(1), give: assets, receive: assets, unmortgage: spaceList });
// Optional body for answering a trade or paying a debt: the mortgaged properties to lift immediately.
export const liftBody = z.object({ unmortgage: spaceList }).optional();
export const tradeParams = z.object({ id: z.string().min(1), tradeId: z.string().min(1) });

// ---- Organiser (admin) requests ----
export const adminLoginBody = z.object({ password: z.string().min(1).max(200) });
export const adminGameModeBody = z.object({ mode: z.enum(['sandbox', 'tournament']) });
export const adminClearBody = z.object({ scope: z.enum(['real', 'sandbox', 'all']) });
export const adminRemovePlayerBody = z.object({ ban: z.boolean().default(false) });
export const adminUnbanBody = z.object({ name: z.string().trim().min(1).max(40) });
