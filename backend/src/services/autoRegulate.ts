import { WorkoutSession, WorkoutProgram } from '../types';

export interface ProgramAdjustment {
  exerciseName: string;
  oldReps: number;
  newReps: number;
  reason: string;
}

/**
 * Looks at the last 3 sessions and adjusts reps per exercise in the active program:
 * - If the user hit ≥100% of target reps in 2+ of the last 3 sessions → +1 rep (progressive overload)
 * - If the user averaged <75% of target reps across sessions where the exercise appeared → -1 rep (deload)
 * Returns a new program with adjusted reps and a list of changes made.
 */
export function autoRegulate(
  program: WorkoutProgram,
  recentSessions: WorkoutSession[],
): { program: WorkoutProgram; adjustments: ProgramAdjustment[] } {
  const last3 = recentSessions.slice(0, 3);
  const adjustments: ProgramAdjustment[] = [];

  const adjustedExercises = program.exercises.map((ex) => {
    // Collect all sets for this exercise across the last 3 sessions
    const logs = last3.flatMap((s) =>
      s.exercises.filter((e) => e.name === ex.name && e.targetReps != null),
    );

    if (logs.length === 0) return ex; // no history for this exercise yet

    // Count sessions (not sets) where the user hit 100%
    const sessionHitCount = last3.reduce((count, s) => {
      const setsInSession = s.exercises.filter(
        (e) => e.name === ex.name && e.targetReps != null,
      );
      if (setsInSession.length === 0) return count;
      const allHit = setsInSession.every((e) => e.reps >= (e.targetReps ?? ex.reps));
      return allHit ? count + 1 : count;
    }, 0);

    // Average completion ratio across all logged sets
    const avgRatio =
      logs.reduce((sum, e) => sum + e.reps / (e.targetReps ?? ex.reps), 0) / logs.length;

    if (sessionHitCount >= 2) {
      adjustments.push({
        exerciseName: ex.name,
        oldReps: ex.reps,
        newReps: ex.reps + 1,
        reason: `Hit target reps in ${sessionHitCount} of last 3 sessions`,
      });
      return { ...ex, reps: ex.reps + 1 };
    }

    if (avgRatio < 0.75 && last3.length >= 2) {
      const newReps = Math.max(1, ex.reps - 1);
      if (newReps !== ex.reps) {
        adjustments.push({
          exerciseName: ex.name,
          oldReps: ex.reps,
          newReps,
          reason: `Avg completion only ${Math.round(avgRatio * 100)}% over last ${last3.length} sessions`,
        });
        return { ...ex, reps: newReps };
      }
    }

    return ex;
  });

  return {
    program: { ...program, exercises: adjustedExercises },
    adjustments,
  };
}
