// The exercise registry — single source of truth for which exercises exist and
// what they train. Imports nothing, so every layer (routes, agent tools, AI
// output validation) can depend on it without an import cycle.
//
// EXERCISE_ENUM is the anti-hallucination guardrail: the seven exercises the
// camera can actually track. exercises.test.ts enforces that MUSCLE_GROUPS
// covers exactly this set.
export const EXERCISE_ENUM = [
  'Squat',
  'PushUp',
  'ShoulderPress',
  'Lunge',
  'BicepCurl',
  'LateralRaise',
  'TricepDip',
] as const;

export type ExerciseName = (typeof EXERCISE_ENUM)[number];

export const TRACKABLE_EXERCISES: ReadonlySet<string> = new Set(EXERCISE_ENUM);

export const MUSCLE_GROUPS: Record<string, string[]> = {
  Squat: ['Quads', 'Glutes', 'Hamstrings'],
  Lunge: ['Quads', 'Glutes', 'Hamstrings'],
  PushUp: ['Chest', 'Triceps', 'Shoulders'],
  ShoulderPress: ['Shoulders', 'Triceps'],
  BicepCurl: ['Biceps'],
  LateralRaise: ['Shoulders'],
  TricepDip: ['Triceps', 'Chest'],
};
