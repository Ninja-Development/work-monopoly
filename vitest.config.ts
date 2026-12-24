import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Dozens of files import the whole stack in parallel; on a busy machine the first test in each can
  // spend several seconds just on cold start, so the 5s default flags healthy tests as hung.
  test: { include: ['tests/**/*.test.ts'], testTimeout: 30_000, hookTimeout: 30_000 },
});
