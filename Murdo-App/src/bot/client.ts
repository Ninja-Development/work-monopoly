import type { EventFeed, GameView } from './types.js';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

export interface Registration {
  playerId: string;
  name: string;
  token: string;
}

export interface Me {
  playerId: string;
  name: string;
  activeGameId: string | null;
}

export interface LeaveConfirmation {
  confirmationCode: string;
  message: string;
}

export type RoomOptions = { sandbox?: boolean; maxPlayers: number; botDelayMs?: number; startCountdownSeconds?: number };

export interface Room {
  id: string;
  players: { id: string; name: string }[];
  playerCount: number;
  maxPlayers: number;
  secondsUntilStart: number | null;
  sandbox: boolean;
}

export class EngineClient {
  constructor(
    private readonly baseUrl: string,
    public token?: string,
    private readonly signal?: AbortSignal,
    private readonly onRateLimit?: (seconds: number) => void,
  ) {}

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = 15_000): Promise<T> {
    for (;;) {
      const headers: Record<string, string> = {};
      if (this.token) headers.authorization = `Bearer ${this.token}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const timeout = AbortSignal.timeout(timeoutMs);
      const response = await fetch(`${this.baseUrl}/api/v1${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: this.signal ? AbortSignal.any([this.signal, timeout]) : timeout,
      });
      if (response.status === 429) {
        const seconds = Number(response.headers.get('retry-after') ?? 5);
        this.onRateLimit?.(Math.max(1, seconds));
        await sleep(Math.max(1, seconds) * 1000, this.signal);
        continue;
      }
      const json = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
      if (!response.ok || json === null) {
        throw new ApiError(
          response.status,
          json?.error?.code ?? 'UNEXPECTED_RESPONSE',
          json?.error?.message ?? `The engine answered ${response.status}`,
        );
      }
      return json as T;
    }
  }

  register = (name: string) => this.request<Registration>('POST', '/register', { name });
  me = () => this.request<Me>('GET', '/me');
  leaderboard = (scope: 'real' | 'sandbox') => this.request<unknown>('GET', `/leaderboard?scope=${scope}&limit=10`);
  rooms = () => this.request<{ rooms: Room[] }>('GET', '/rooms');
  createGame = (options: RoomOptions) => this.request<GameView>('POST', '/games', options);
  join = (gameId: string, piece: string) => this.request<GameView>('POST', `${game(gameId)}/players`, { piece });
  quickJoin = (piece: string) => this.request<GameView>('POST', '/rooms/quick-join', { piece });
  view = (gameId: string) => this.request<GameView>('GET', game(gameId));
  act = (gameId: string, path: string, body?: unknown) => this.request<GameView>('POST', `${game(gameId)}/${path}`, body);
  events = (gameId: string, after: number, waitSeconds: number) =>
    this.request<EventFeed>(
      'GET',
      `${game(gameId)}/events?after=${after}&limit=200&waitSeconds=${waitSeconds}`,
      undefined,
      (waitSeconds + 15) * 1000,
    );
  askToLeave = (gameId: string) => this.request<LeaveConfirmation>('POST', `${game(gameId)}/leave`);
  confirmLeave = (gameId: string, confirmationCode: string) =>
    this.request<GameView>('POST', `${game(gameId)}/leave/confirm`, { confirmationCode });
}

const game = (id: string) => `/games/${encodeURIComponent(id)}`;
