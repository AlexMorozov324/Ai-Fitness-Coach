// Muscle-group mapping for every camera-trackable exercise.
// Single source of truth — used by the analytics route and the agent's
// get_analytics tool. Must cover every name in EXERCISE_ENUM (agentTools.ts);
// muscleGroups.test.ts enforces that.
export const MUSCLE_GROUPS: Record<string, string[]> = {
  Squat: ['Quads', 'Glutes', 'Hamstrings'],
  Lunge: ['Quads', 'Glutes', 'Hamstrings'],
  PushUp: ['Chest', 'Triceps', 'Shoulders'],
  ShoulderPress: ['Shoulders', 'Triceps'],
  BicepCurl: ['Biceps'],
  LateralRaise: ['Shoulders'],
  TricepDip: ['Triceps', 'Chest'],
};
