import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['test/workers/**/*.test.ts', 'test/e2e/**'],
    environment: 'node',
  },
});
