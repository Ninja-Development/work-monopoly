import { describe, expect, it } from 'vitest';
import { DEFAULT_TOKEN_TTL_MS, tokenTtlFromEnv } from '../../src/store/tokens.js';

const DAY = 24 * 3_600_000;

describe('token lifetime from the environment', () => {
  it('defaults to 30 days', () => {
    expect(DEFAULT_TOKEN_TTL_MS).toBe(30 * DAY);
    expect(tokenTtlFromEnv({})).toBe(30 * DAY);
  });

  it('reads whole days, with 0 meaning tokens never expire', () => {
    expect(tokenTtlFromEnv({ TOKEN_TTL_DAYS: '90' })).toBe(90 * DAY);
    expect(tokenTtlFromEnv({ TOKEN_TTL_DAYS: '0' })).toBe(0);
  });

  it('refuses nonsense, naming the variable', () => {
    for (const bad of ['-1', '1.5', 'soon', '30d']) expect(() => tokenTtlFromEnv({ TOKEN_TTL_DAYS: bad })).toThrow(/TOKEN_TTL_DAYS/);
  });
});
