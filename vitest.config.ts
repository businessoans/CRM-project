import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Keep test output quiet; the app logs to stdout/stderr as JSON.
    silent: true,
  },
});
