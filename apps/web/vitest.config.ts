import { defineConfig } from 'vitest/config';

// Unit tests for the web app's pure modules (scroll decisions, toasts, errors).
export default defineConfig({
  // Resolve @chat/shared to its TypeScript source, so tests don't need a build first.
  resolve: { conditions: ['development'] },
  ssr: { resolve: { conditions: ['development'] } },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
