import { describe, it, expect } from 'vitest';
import { MUSCLE_GROUPS } from './muscleGroups';
import { EXERCISE_ENUM } from './agentTools';

// Drift guard: this caught a real bug — TricepDip was added to the exercise
// enum but never to the analytics muscle-group map, so dip reps silently
// vanished from the "muscles trained this week" panel.
describe('MUSCLE_GROUPS', () => {
  it('covers every camera-trackable exercise in EXERCISE_ENUM', () => {
    for (const exercise of EXERCISE_ENUM) {
      expect(MUSCLE_GROUPS[exercise], `missing muscle groups for ${exercise}`).toBeDefined();
      expect(MUSCLE_GROUPS[exercise].length).toBeGreaterThan(0);
    }
  });

  it('contains no exercises outside the enum', () => {
    const enumSet = new Set<string>(EXERCISE_ENUM);
    for (const name of Object.keys(MUSCLE_GROUPS)) {
      expect(enumSet.has(name), `${name} is not a camera-trackable exercise`).toBe(true);
    }
  });
});
