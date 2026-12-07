import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/helpers/dynamodb-local.ts'],
    testTimeout: 20_000,
    hookTimeout: 60_000,
    env: { LOG_REQUESTS: '0' },
  },
});
