import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      // Unit tests run in Node without a browser. A small in-memory fake
      // stands in for the extension APIs used by lib/storage.ts and
      // lib/scheduler.ts.
      'webextension-polyfill': path.resolve(root, 'tests/mocks/browser.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    restoreMocks: true,
  },
});
