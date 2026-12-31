import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Action } from '../../engine/index.js';
import { leaderboardQuery, bidBody, confirmLeaveBody, createBody, eventsQuery, idParams, streamQuery, joinBody, registerBody, liftBody, spaceBody, tradeBody, tradeParams } from '../schemas.js';
import { EngineError } from '../../engine/index.js';
import type { AuthenticatedPlayer } from '../../store/gameRepository.js';
import type { GameService } from '../../store/gameService.js';
import type { RateLimiter } from '../rateLimit.js';

function bearer(req: FastifyRequest): string | undefined {
  return /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
}

declare module 'fastify' {
  interface FastifyRequest {
    /** The registered player making the request (set by the auth hook below). */
    player: AuthenticatedPlayer;
  }
}

export function registerGameRoutes(app: FastifyInstance, svc: GameService, limiter: RateLimiter) {
  // Registration is the only open door: it hands out the credential everything else needs.
  app.post('/api/v1/register', async (req, reply) => {
    limiter.guard(reply, 'registerPerHour', req.ip); // counts failed attempts too: they cost the same
    const { name } = registerBody.parse(req.body);
    return reply.status(201).send(await svc.register(name));
  });

  // Everything else lives in a child plugin context so the auth hook covers exactly these routes.
  // (Fastify applies a hook to every route in its context regardless of registration order, so a
  // hook on `app` itself would also lock out registration, /health and the OpenAPI document.)
  void app.register(async (secured) => {
    secured.decorateRequest('player');
    secured.addHook('onRequest', async (req, reply) => {
      // An address that keeps sending bad credentials is refused before its next guess is even looked at.
      limiter.guard(reply, 'authFailuresPerMinute', req.ip, { count: false });
      try {
        req.player = await svc.authenticate(bearer(req));
      } catch (e) {
        if (e instanceof EngineError && (e.code === 'NOT_REGISTERED' || e.code === 'TOKEN_EXPIRED')) limiter.guard(reply, 'authFailuresPerMinute', req.ip);
        throw e;
      }
      limiter.guard(reply, 'requestsPerMinute', req.player.id);
    });
    registerSecuredRoutes(secured, svc);
  });
}

function registerSecuredRoutes(app: FastifyInstance, svc: GameService) {
  app.get('/api/v1/me', async (req) => svc.me(req.player));
  app.get('/api/v1/leaderboard', async (req) => {
    const { limit, offset, scope } = leaderboardQuery.parse(req.query);
    return svc.leaderboard(req.player, limit, offset, scope);
  });
  app.post('/api/v1/me/token', async (req) => svc.rotateToken(req.player));

  app.post('/api/v1/games', async (req, reply) => {
    return reply.status(201).send(await svc.create(createBody.parse(req.body)));
  });

  app.get('/api/v1/games', async () => svc.liveGames());

  app.get('/api/v1/games/:id', async (req) => svc.get(idParams.parse(req.params).id));

  // Leaving takes two requests: the first only describes the cost and returns a code, the second (with that code) leaves.
  // The event feed: everything that happens in a game, numbered, so clients never have to diff state.
  app.get('/api/v1/games/:id/events', async (req) => {
    const { id } = idParams.parse(req.params);
    const q = eventsQuery.parse(req.query);
    const gone = new AbortController();
    req.raw.on('close', () => gone.abort()); // stop waiting if the client hangs up
    return svc.events(id, q.after, q.limit, q.waitSeconds * 1000, gone.signal);
  });

  // The same feed as a Server-Sent Events stream: replays from `Last-Event-ID` (or ?after=), then stays open.
  const streams = new Set<() => void>();
  // preClose runs before the server stops accepting connections; ending the streams then lets it shut down.
  app.addHook('preClose', async () => {
    for (const end of [...streams]) end();
  });
  app.get('/api/v1/games/:id/events/stream', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const header = Number(req.headers['last-event-id']);
    let cursor = Number.isInteger(header) && header >= 0 && req.headers['last-event-id'] !== undefined ? header : (streamQuery.parse(req.query).after ?? 0);
    await svc.get(id); // unknown game: a normal 404 before the stream opens
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write('retry: 3000\n: connected\n\n');

    // One drain at a time, in order; a notification that arrives mid-drain triggers another pass.
    let draining = false;
    let again = false;
    const drain = async () => {
      if (draining) return void (again = true);
      draining = true;
      try {
        do {
          again = false;
          const { events } = await svc.events(id, cursor, 200);
          for (const record of events) {
            res.write(`id: ${record.seq}\nevent: ${record.event.type}\ndata: ${JSON.stringify(record)}\n\n`);
            cursor = record.seq;
          }
          if (events.length === 200) again = true;
        } while (again);
      } catch {
        end();
      } finally {
        draining = false;
      }
    };
    const unsubscribe = svc.subscribe(id, () => void drain());
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15_000);
    heartbeat.unref();
    function end() {
      clearInterval(heartbeat);
      unsubscribe();
      streams.delete(end);
      if (!res.writableEnded) res.end();
    }
    streams.add(end);
    req.raw.on('close', end);
    void drain(); // the backlog
  });

  // Rooms: open lobbies waiting for players. Joining one by id is POST /games/:id/players.
  app.get('/api/v1/rooms', async () => ({ rooms: await svc.rooms() }));
  app.post('/api/v1/rooms/quick-join', async (req, reply) => {
    const { piece } = joinBody.parse(req.body);
    const joined = await svc.quickJoin(req.player, piece);
    return reply.status(joined.rejoined ? 200 : 201).send(joined);
  });

  app.post('/api/v1/games/:id/leave', async (req) => svc.requestLeave(idParams.parse(req.params).id, req.player.id));
  app.post('/api/v1/games/:id/leave/confirm', async (req) => {
    const { id } = idParams.parse(req.params);
    const { confirmationCode } = confirmLeaveBody.parse(req.body);
    return svc.confirmLeave(id, req.player.id, confirmationCode);
  });

  app.post('/api/v1/games/:id/players', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const { piece } = joinBody.parse(req.body);
    const joined = await svc.join(id, req.player, piece);
    return reply.status(joined.rejoined ? 200 : 201).send(joined); // 200: already seated here, nothing changed
  });

  // Actions that take no payload
  const simple: Record<string, Action['type']> = {
    roll: 'roll_dice',
    'buy-property': 'buy_property',
    'decline-property': 'decline_property',
    'auction/pass': 'auction_pass',
    'pay-jail-fine': 'pay_jail_fine',
    'use-jail-card': 'use_jail_card',
    'declare-bankruptcy': 'declare_bankruptcy',
    'end-turn': 'end_turn',
  };
  for (const [path, type] of Object.entries(simple)) {
    app.post(`/api/v1/games/:id/actions/${path}`, async (req) => {
      const { id } = idParams.parse(req.params);
      return svc.act(id, req.player.id, { type } as Action);
    });
  }

  // Paying a debt may lift inherited mortgages in the same step.
  app.post('/api/v1/games/:id/actions/pay-debt', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = liftBody.parse(req.body);
    return svc.act(id, req.player.id, { type: 'pay_debt', unmortgage: body?.unmortgage ?? [] });
  });

  // Actions with payload
  const withSpace: Record<string, 'mortgage_property' | 'unmortgage_property' | 'build' | 'sell_building'> = {
    mortgage: 'mortgage_property',
    unmortgage: 'unmortgage_property',
    build: 'build',
    'sell-building': 'sell_building',
  };
  for (const [path, type] of Object.entries(withSpace)) {
    app.post(`/api/v1/games/:id/actions/${path}`, async (req) => {
      const { id } = idParams.parse(req.params);
      const { spaceIndex } = spaceBody.parse(req.body);
      return svc.act(id, req.player.id, { type, spaceIndex });
    });
  }

  app.post('/api/v1/games/:id/actions/auction/bid', async (req) => {
    const { id } = idParams.parse(req.params);
    const { amount } = bidBody.parse(req.body);
    return svc.act(id, req.player.id, { type: 'auction_bid', amount });
  });

  // Trades: propose, then the recipient accepts or rejects, or the proposer withdraws.
  app.post('/api/v1/games/:id/trades', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = tradeBody.parse(req.body);
    const result = await svc.act(id, req.player.id, { type: 'propose_trade', ...body });
    return reply.status(201).send(result);
  });

  app.post('/api/v1/games/:id/trades/:tradeId/accept', async (req) => {
    const { id, tradeId } = tradeParams.parse(req.params);
    const body = liftBody.parse(req.body);
    return svc.act(id, req.player.id, { type: 'accept_trade', tradeId, unmortgage: body?.unmortgage ?? [] });
  });

  const tradeResponses = { reject: 'reject_trade', cancel: 'cancel_trade' } as const;
  for (const [path, type] of Object.entries(tradeResponses)) {
    app.post(`/api/v1/games/:id/trades/:tradeId/${path}`, async (req) => {
      const { id, tradeId } = tradeParams.parse(req.params);
      return svc.act(id, req.player.id, { type, tradeId });
    });
  }
}
