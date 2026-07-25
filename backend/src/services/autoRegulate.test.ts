import { describe, it, expect } from 'vitest';
import { autoRegulate } from './autoRegulate';
import { WorkoutProgram, WorkoutSession } from '../types';

// autoRegulate is the deterministic (non-AI) half of the coaching loop: the
// agent's auto_regulate_program tool just calls this function and reports
// its output. Because it's pure and has no I/O, it's the cheapest, fastest,
// most reliable layer to test exhaustively — and it's the layer where a bug
// would silently corrupt someone's training program.

function program(exercises: WorkoutProgram['exercises']): WorkoutProgram {
  return { workoutName: 'Test Program', warmup: [], exercises };
}

function session(
  date: string,
  exercises: Array<{ name: string; reps: number; targetReps?: number }>,
): WorkoutSession {
  return {
    id: `s-${date}`,
    userId: 'u1',
    date,
    totalDurationSeconds: 600,
    exercises: exercises.map((e) => ({ ...e, durationSeconds: 60, feedback: [] })),
  };
}

describe('autoRegulate', () => {
  it('adds +1 rep when the user hit target reps in 2 of the last 3 sessions', () => {
    const prog = program([{ name: 'Squat', sets: 3, reps: 10, restSeconds: 60, coachNotes: '' }]);
    const sessions = [
      session('2026-07-20', [{ name: 'Squat', reps: 10, targetReps: 10 }]), // hit
      session('2026-07-18', [{ name: 'Squat', reps: 8, targetReps: 10 }]), // miss
      session('2026-07-16', [{ name: 'Squat', reps: 10, targetReps: 10 }]), // hit
    ];

    const { program: result, adjustments } = autoRegulate(prog, sessions);

    expect(result.exercises[0].reps).toBe(11);
    expect(adjustments).toHaveLength(1);
    expect(adjustments[0]).toMatchObject({ exerciseName: 'Squat', oldReps: 10, newReps: 11 });
    expect(adjustments[0].reason).toMatch(/2 of last 3/);
  });

  it('leaves reps unchanged when only 1 of 3 sessions hit target but average completion is healthy', () => {
    const prog = program([{ name: 'Squat', sets: 3, reps: 10, restSeconds: 60, coachNotes: '' }]);
    const sessions = [
      session('2026-07-20', [{ name: 'Squat', reps: 10, targetReps: 10 }]), // 100%
      session('2026-07-18', [{ name: 'Squat', reps: 8, targetReps: 10 }]), // 80%
      session('2026-07-16', [{ name: 'Squat', reps: 8, targetReps: 10 }]), // 80%
    ];

    const { program: result, adjustments } = autoRegulate(prog, sessions);

    expect(result.exercises[0].reps).toBe(10);
    expect(adjustments).toHaveLength(0);
  });

  it('subtracts 1 rep when average completion across 2+ sessions is below 75%', () => {
    const prog = program([{ name: 'Squat', sets: 3, reps: 10, restSeconds: 60, coachNotes: '' }]);
    const sessions = [
      session('2026-07-20', [{ name: 'Squat', reps: 6, targetReps: 10 }]), // 60%
      session('2026-07-18', [{ name: 'Squat', reps: 6, targetReps: 10 }]), // 60%
    ];

    const { program: result, adjustments } = autoRegulate(prog, sessions);

    expect(result.exercises[0].reps).toBe(9);
    expect(adjustments[0]).toMatchObject({ exerciseName: 'Squat', oldReps: 10, newReps: 9 });
    expect(adjustments[0].reason).toMatch(/60%/);
  });

  it('never drops reps below 1, and does not report a no-op adjustment at the floor', () => {
    const prog = program([{ name: 'Squat', sets: 3, reps: 1, restSeconds: 60, coachNotes: '' }]);
    const sessions = [
      session('2026-07-20', [{ name: 'Squat', reps: 0, targetReps: 1 }]),
      session('2026-07-18', [{ name: 'Squat', reps: 0, targetReps: 1 }]),
    ];

    const { program: result, adjustments } = autoRegulate(prog, sessions);

    expect(result.exercises[0].reps).toBe(1);
    expect(adjustments).toHaveLength(0); // reps didn't actually change, so nothing to report
  });

  it('ignores exercises with no history, and logged sets with no recorded target', () => {
    const prog = program([
      { name: 'BicepCurl', sets: 3, reps: 12, restSeconds: 45, coachNotes: '' },
    ]);
    const sessions = [
      // BicepCurl was logged but with no targetReps (e.g. a free-form set) — must not count.
      session('2026-07-20', [{ name: 'BicepCurl', reps: 12 }]),
    ];

    const { program: result, adjustments } = autoRegulate(prog, sessions);

    expect(result.exercises[0].reps).toBe(12);
    expect(adjustments).toHaveLength(0);
  });

  it('adjusts multiple exercises independently in the same program', () => {
    const prog = program([
      { name: 'Squat', sets: 3, reps: 10, restSeconds: 60, coachNotes: '' },
      { name: 'PushUp', sets: 3, reps: 15, restSeconds: 45, coachNotes: '' },
    ]);
    const sessions = [
      session('2026-07-20', [
        { name: 'Squat', reps: 10, targetReps: 10 }, // hit
        { name: 'PushUp', reps: 9, targetReps: 15 }, // 60%
      ]),
      session('2026-07-18', [
        { name: 'Squat', reps: 10, targetReps: 10 }, // hit
        { name: 'PushUp', reps: 9, targetReps: 15 }, // 60%
      ]),
    ];

    const { program: result, adjustments } = autoRegulate(prog, sessions);

    expect(result.exercises.find((e) => e.name === 'Squat')?.reps).toBe(11);
    expect(result.exercises.find((e) => e.name === 'PushUp')?.reps).toBe(14);
    expect(adjustments).toHaveLength(2);
    expect(adjustments.map((a) => a.exerciseName).sort()).toEqual(['PushUp', 'Squat']);
  });

  it('only looks at the most recent 3 sessions, ignoring older history', () => {
    const prog = program([{ name: 'Squat', sets: 3, reps: 10, restSeconds: 60, coachNotes: '' }]);
    const sessions = [
      session('2026-07-20', [{ name: 'Squat', reps: 10, targetReps: 10 }]), // hit (in window)
      session('2026-07-18', [{ name: 'Squat', reps: 10, targetReps: 10 }]), // hit (in window)
      session('2026-07-16', [{ name: 'Squat', reps: 4, targetReps: 10 }]), // miss (in window)
      session('2026-07-14', [{ name: 'Squat', reps: 0, targetReps: 10 }]), // outside window — must be ignored
    ];

    const { adjustments } = autoRegulate(prog, sessions);

    // 2 of the 3 most-recent sessions hit target, so it should progress despite
    // the very bad 4th session sitting just outside the window.
    expect(adjustments[0]).toMatchObject({ newReps: 11 });
  });
});
