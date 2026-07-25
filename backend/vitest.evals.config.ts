import { defineConfig } from 'vitest/config';

// Live LLM eval suite: makes real OpenAI API calls. Kept in a separate config
// (rather than a CLI filter) so it can never be picked up by an unqualified
// `vitest run`. Actual runs are additionally gated inside the test file
// itself via RUN_LLM_EVALS=1 — see coachAgent.eval.test.ts.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.eval.test.ts'],
    testTimeout: 90_000,
    hookTimeout: 30_000,
  },
});
