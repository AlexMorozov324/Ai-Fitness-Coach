import { defineConfig } from 'vitest/config';

// Unit tests for the pure exercise-analysis logic (rep-counting state machines,
// thresholds, debouncing, form-fault gating). No camera, no DOM, no network —
// analyzers are pure functions over synthetic landmark arrays.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    testTimeout: 15_000,
  },
});
