import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/** The bot's login. The token is shown only once at registration, so it is kept to survive a restart. */
export interface SavedLogin {
  name: string;
  playerId: string;
  token: string;
}

export function loadLogin(file: string): SavedLogin | null {
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as Partial<SavedLogin>;
    return typeof data.name === 'string' && typeof data.playerId === 'string' && typeof data.token === 'string'
      ? { name: data.name, playerId: data.playerId, token: data.token }
      : null;
  } catch {
    return null; // a damaged file is the same as none: register again
  }
}

export function saveLogin(file: string, login: SavedLogin): void {
  writeFileSync(file, JSON.stringify(login, null, 2), { encoding: 'utf8', mode: 0o600 });
}
