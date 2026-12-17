import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'shared'),
      '@pipeline': path.resolve(__dirname, 'pipeline'),
      '@src': path.resolve(__dirname, 'src'),
    },
  },
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    environment: 'node',
    env: {
      DEBUG_PRINT_LIMIT: '1500',
    },
    testTimeout: 60000,
    hookTimeout: 30000,
  },
});
