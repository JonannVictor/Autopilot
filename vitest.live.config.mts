import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

// Live validation of the AI providers (npm run test:live): REAL calls to the
// provider APIs, with a minimal prompt each. Never part of `npm test`. Each
// provider runs only when its key is in .env.local; the invalid-key fallback
// check always runs (free: rejected at authentication).
export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('.', import.meta.url)),
      'server-only': fileURLToPath(new URL('./node_modules/server-only/empty.js', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/live/**/*.test.ts'],
    env: loadEnv('test', process.cwd(), ''),
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 60_000,
  },
});
