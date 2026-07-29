import { defineConfig } from 'vitest/config';

// Fast, deterministic suite: unit tests + tool tests + contract tests.
// No network access, no API key needed. This is what `npm test` runs.
// Live LLM evals live in *.eval.test.ts and are excluded here — see
// vitest.evals.config.ts and AI_AGENT_TESTING.md.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.eval.test.ts'],
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
