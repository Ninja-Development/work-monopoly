import type { ActionResult, EventFeed, GameView, JoinResult, Leaderboard, Me, Registration, TradeAssets } from './types.js';

/** The engine refused a request. `code` is its machine-readable error code, e.g. NOT_YOUR_TURN. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = 'ApiError';
  }
}

type Fetch = typeof fetch;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A thin, typed wrapper over the engine's HTTP API. It holds the bot's token and adds no game logic. */
export class EngineClient {
  constructor(
    private baseUrl: string,
    /** The bearer token from registration. Set it after `register`, or before, if already known. */
    public token: string | null = null,
    private doFetch: Fetch = fetch,
    private sleep: (ms: number) => Promise<void> = wait,
  ) {}

  /** Sends a request. A 429 (rate limited) is waited out and retried, since the engine says how long to wait. */
  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.doFetch(`${this.baseUrl}/api/v1${path}`, {
        method,
        headers: {
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await res.text();
      const json: unknown = text ? JSON.parse(text) : null;
      if (res.ok) return json as T;
      if (res.status === 429 && attempt < 5) {
        await this.sleep(Math.max(1, Number(res.headers.get('retry-after')) || 1) * 1000);
        continue;
      }
      const error = (json as { error?: { code?: string; message?: string } } | null)?.error;
      throw new ApiError(res.status, error?.code ?? 'UNKNOWN', error?.message ?? `HTTP ${res.status}`);
    }
  }

  // ---- Identity ----
  /** Registers under a unique name. The token it returns is shown only once, so keep it. */
  async register(name: string): Promise<Registration> {
    const registration = await this.request<Registration>('POST', '/register', { name });
    this.token = registration.token;
    return registration;
  }
  me(): Promise<Me> {
    return this.request('GET', '/me');
  }

  /** Players ranked by points over finished games. */
  leaderboard(limit = 20, offset = 0): Promise<Leaderboard> {
    return this.request('GET', `/leaderboard?limit=${limit}&offset=${offset}`);
  }

  // ---- Finding and joining a game ----
  /** Makes a game (a room). `options` are the house-rule settings, e.g. { startingCash: 300 }. */
  createGame(options: Record<string, unknown> = {}): Promise<GameView> {
    return this.request('POST', '/games', options);
  }
  /** Joins the fullest open room, or opens a new one. */
  quickJoin(piece: string): Promise<JoinResult & { roomCreated: boolean }> {
    return this.request('POST', '/rooms/quick-join', { piece });
  }
  join(gameId: string, piece: string): Promise<JoinResult> {
    return this.request('POST', `/games/${gameId}/players`, { piece });
  }

  /** Leaves a game for good. The engine asks twice (to be sure), and this answers both steps. */
  async leave(gameId: string): Promise<ActionResult> {
    const ask = await this.request<{ confirmationCode: string }>('POST', `/games/${gameId}/leave`, {});
    return this.request('POST', `/games/${gameId}/leave/confirm`, { confirmationCode: ask.confirmationCode });
  }

  // ---- Reading a game ----
  /** The state and what every player may do now. */
  game(gameId: string): Promise<GameView> {
    return this.request('GET', `/games/${gameId}`);
  }
  /** Events after `after`. With `waitSeconds`, waits for the next one if there is none yet (long polling). */
  events(gameId: string, after: number, waitSeconds = 0): Promise<EventFeed> {
    return this.request('GET', `/games/${gameId}/events?after=${after}&waitSeconds=${waitSeconds}`);
  }

  // ---- Actions. Each returns the new game view, so the bot rarely needs to ask again. ----
  private act(gameId: string, path: string, body?: unknown): Promise<ActionResult> {
    return this.request('POST', `/games/${gameId}/actions/${path}`, body ?? {});
  }
  roll(gameId: string) { return this.act(gameId, 'roll'); }
  buyProperty(gameId: string) { return this.act(gameId, 'buy-property'); }
  declineProperty(gameId: string) { return this.act(gameId, 'decline-property'); }
  bid(gameId: string, amount: number) { return this.act(gameId, 'auction/bid', { amount }); }
  passAuction(gameId: string) { return this.act(gameId, 'auction/pass'); }
  payJailFine(gameId: string) { return this.act(gameId, 'pay-jail-fine'); }
  useJailCard(gameId: string) { return this.act(gameId, 'use-jail-card'); }
  mortgage(gameId: string, spaceIndex: number) { return this.act(gameId, 'mortgage', { spaceIndex }); }
  unmortgage(gameId: string, spaceIndex: number) { return this.act(gameId, 'unmortgage', { spaceIndex }); }
  build(gameId: string, spaceIndex: number) { return this.act(gameId, 'build', { spaceIndex }); }
  sellBuilding(gameId: string, spaceIndex: number) { return this.act(gameId, 'sell-building', { spaceIndex }); }
  payDebt(gameId: string) { return this.act(gameId, 'pay-debt'); }
  declareBankruptcy(gameId: string) { return this.act(gameId, 'declare-bankruptcy'); }
  endTurn(gameId: string) { return this.act(gameId, 'end-turn'); }
  /** Offers a trade: `give` is what we hand over, `receive` what we ask for. It stays open until answered, withdrawn or expired. */
  proposeTrade(gameId: string, offer: { toPlayerId: string; give: TradeAssets; receive: TradeAssets }): Promise<ActionResult> {
    return this.request('POST', `/games/${gameId}/trades`, { ...offer, unmortgage: [] });
  }
  acceptTrade(gameId: string, tradeId: string): Promise<ActionResult> {
    return this.request('POST', `/games/${gameId}/trades/${tradeId}/accept`, {});
  }
  rejectTrade(gameId: string, tradeId: string): Promise<ActionResult> {
    return this.request('POST', `/games/${gameId}/trades/${tradeId}/reject`, {});
  }
}
