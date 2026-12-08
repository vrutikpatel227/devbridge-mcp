import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@devbridge/agent': path.resolve(import.meta.dirname, 'agent/src/index.ts'),
      '@devbridge/server': path.resolve(import.meta.dirname, 'server/src/index.ts'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 30000,
  },
});
