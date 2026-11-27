import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Resolve @chat/shared to its TypeScript source, so tests don't need a build first.
  resolve: { conditions: ['development'] },
  ssr: { resolve: { conditions: ['development'] } },
  test: {
    environment: 'node',
    globalSetup: './test/global-setup.ts',
    // All test files share one database.
    fileParallelism: false,
  },
});
