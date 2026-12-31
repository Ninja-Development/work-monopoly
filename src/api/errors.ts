import type { FastifyError, FastifyInstance, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import { EngineError, type EngineErrorCode } from '../engine/index.js';

const STATUS: Partial<Record<EngineErrorCode, number>> = {
  GAME_NOT_FOUND: 404,
  TRADE_NOT_FOUND: 404,
  PLAYER_NOT_FOUND: 401,
  NOT_REGISTERED: 401,
  TOKEN_EXPIRED: 401,
  RATE_LIMITED: 429,
  NOT_IN_GAME: 403,
  NAME_TAKEN: 409,
  NAME_BANNED: 403,
  SANDBOX_ONLY: 403,
  TOURNAMENT_ONLY: 403,
  NOT_ADMIN: 401,
  UNKNOWN_PLAYER: 404,
  LEAVE_NOT_CONFIRMED: 409,
  ALREADY_IN_GAME: 409,
  NOT_YOUR_TURN: 409,
  NOT_IMPLEMENTED: 501,
};

/** Codes the API layer adds to the engine's: for requests that never reach a rule. */
export const API_ERROR_CODES = ['VALIDATION_ERROR', 'NOT_FOUND', 'PAYLOAD_TOO_LARGE', 'UNSUPPORTED_MEDIA_TYPE', 'INTERNAL_ERROR'] as const;
type ApiErrorCode = (typeof API_ERROR_CODES)[number];

const CLIENT_ERRORS: Partial<Record<number, ApiErrorCode>> = { 404: 'NOT_FOUND', 413: 'PAYLOAD_TOO_LARGE', 415: 'UNSUPPORTED_MEDIA_TYPE' };

const send = (reply: FastifyReply, status: number, code: string, message: string) => reply.status(status).send({ error: { code, message } });

/**
 * A fault Fastify found before any handler ran (bad JSON, body too large, malformed URL). It is the
 * caller's mistake, so it keeps its 4xx status. Returns false for anything else.
 */
export function sendClientError(err: FastifyError, reply: FastifyReply): boolean {
  const status = err.statusCode;
  if (status === undefined || status < 400 || status >= 500) return false;
  // Fastify's URL messages quote the whole URL back, which can be enormous.
  const message = err.code === 'FST_ERR_BAD_URL' || err.code === 'FST_ERR_MAX_PARAM_LENGTH' ? 'The URL is not valid' : err.message;
  send(reply, status, CLIENT_ERRORS[status] ?? 'VALIDATION_ERROR', message);
  return true;
}

export const sendUnexpected = (reply: FastifyReply) => send(reply, 500, 'INTERNAL_ERROR', 'Unexpected error');

/** Consistent error shape: { error: { code, message } } */
export function registerErrorHandler(app: FastifyInstance) {
  app.setNotFoundHandler((_req, reply) => send(reply, 404, 'NOT_FOUND', 'No such endpoint'));
  app.setErrorHandler((err: FastifyError, _req, reply) => {
    if (err instanceof EngineError) {
      return reply.status(STATUS[err.code] ?? 422).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') } });
    }
    if (sendClientError(err, reply)) return reply;
    app.log.error(err);
    return sendUnexpected(reply);
  });
}
