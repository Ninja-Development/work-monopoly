import type { Registration } from './types';

const KEY = 'work-monopoly.viewer';

export function loadCredentials(): Registration | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Registration) : null;
  } catch {
    return null;
  }
}

export function saveCredentials(r: Registration): void {
  localStorage.setItem(KEY, JSON.stringify(r));
}

export function forgetCredentials(): void {
  localStorage.removeItem(KEY);
}
