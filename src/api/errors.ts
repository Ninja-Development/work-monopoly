import type { FastifyInstance } from 'fastify';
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
  NOT_ADMIN: 401,
  UNKNOWN_PLAYER: 404,
  LEAVE_NOT_CONFIRMED: 409,
  ALREADY_IN_GAME: 409,
  NOT_YOUR_TURN: 409,
  NOT_IMPLEMENTED: 501,
};

/** Consistent error shape: { error: { code, message } } */
export function registerErrorHandler(app: FastifyInstance) {
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof EngineError) {
      return reply.status(STATUS[err.code] ?? 422).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') } });
    }
    app.log.error(err);
    return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected error' } });
  });
}
