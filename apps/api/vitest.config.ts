import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    globalSetup: ['./src/db/test/global-setup.ts'],
    // Integration tests share one database and truncate it, so files must not run in parallel.
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
