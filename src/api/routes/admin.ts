import type { FastifyInstance, FastifyRequest } from 'fastify';
import { EngineError } from '../../engine/index.js';
import type { GameService } from '../../store/gameService.js';
import type { AdminSessions } from '../adminAuth.js';
import type { RateLimiter } from '../rateLimit.js';
import { adminClearBody, adminGameModeBody, adminLoginBody, adminRemovePlayerBody, adminUnbanBody, idParams } from '../schemas.js';
import { z } from 'zod';

const bearer = (req: FastifyRequest) => /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
const playerParams = z.object({ id: z.string().min(1).max(100) });

export interface AdminHooks {
  /** Shuts the server down cleanly and exits so a supervisor can start it again. Omitted where that makes no sense (tests). */
  restart?: () => void;
  startedAt: number;
  now: () => number;
}

/** The organiser's endpoints: a password login, then management commands under /api/v1/admin. */
export function registerAdminRoutes(app: FastifyInstance, svc: GameService, limiter: RateLimiter, sessions: AdminSessions, hooks: AdminHooks) {
  app.post('/api/v1/admin/login', async (req, reply) => {
    // Wrong guesses count against the address, and an address past the limit is refused before its next guess is read.
    limiter.guard(reply, 'authFailuresPerMinute', req.ip, { count: false });
    const { password } = adminLoginBody.parse(req.body);
    const session = sessions.login(password);
    if (!session) {
      limiter.guard(reply, 'authFailuresPerMinute', req.ip);
      throw new EngineError('NOT_ADMIN', 'Wrong password');
    }
    return session;
  });

  void app.register(async (admin) => {
    admin.addHook('onRequest', async (req, reply) => {
      limiter.guard(reply, 'authFailuresPerMinute', req.ip, { count: false });
      try {
        sessions.require(bearer(req));
      } catch (e) {
        limiter.guard(reply, 'authFailuresPerMinute', req.ip);
        throw e;
      }
    });

    admin.post('/api/v1/admin/logout', async (req) => {
      sessions.logout(bearer(req));
      return { loggedOut: true };
    });
    admin.get('/api/v1/admin/overview', async () => ({
      ...(await svc.adminOverview()),
      startedAt: hooks.startedAt,
      uptimeSeconds: Math.floor((hooks.now() - hooks.startedAt) / 1000),
      canRestart: hooks.restart !== undefined,
    }));
    admin.get('/api/v1/admin/games', async () => svc.adminGames());
    admin.post('/api/v1/admin/games/delete-played', async () => svc.adminDeletePlayedGames());
    admin.post('/api/v1/admin/games/:id/restart', async (req) => svc.adminRestartGame(idParams.parse(req.params).id));
    admin.post('/api/v1/admin/games/:id/abort', async (req) => svc.adminAbortGame(idParams.parse(req.params).id));
    admin.post('/api/v1/admin/games/:id/delete', async (req) => svc.adminDeleteGame(idParams.parse(req.params).id));
    admin.get('/api/v1/admin/players', async () => svc.adminPlayers());
    admin.post('/api/v1/admin/players/:id/remove', async (req) => {
      const { id } = playerParams.parse(req.params);
      return svc.adminRemovePlayer(id, adminRemovePlayerBody.parse(req.body ?? {}).ban);
    });
    admin.post('/api/v1/admin/bans/remove', async (req) => svc.adminUnban(adminUnbanBody.parse(req.body).name));
    admin.post('/api/v1/admin/leaderboard/clear', async (req) => svc.adminClearLeaderboard(adminClearBody.parse(req.body).scope));
    admin.post('/api/v1/admin/game-mode', async (req) => svc.adminSetGameMode(adminGameModeBody.parse(req.body).mode));
    admin.post('/api/v1/admin/server/restart', async (req, reply) => {
      if (!hooks.restart) throw new EngineError('NOT_IMPLEMENTED', 'This server was not started in a way that can restart itself');
      const restart = hooks.restart;
      // Answer first, then go: the dashboard should hear that the restart was accepted.
      reply.raw.once('finish', () => setImmediate(restart));
      return reply.status(202).send({ restarting: true });
    });
  });
}
