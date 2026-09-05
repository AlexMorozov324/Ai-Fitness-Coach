import { describe, it, expect } from 'vitest';
import { buildSeedContext } from './coachAgent';
import { UserProfile, WorkoutSession } from '../types';

const profile: UserProfile = {
  userId: 'tester',
  displayName: 'Tester',
  age: '30',
  weight: '74kg',
  goals: 'Build Muscle',
  medicalIssues: '',
  lastAnalysisDate: '',
};

const session: WorkoutSession = {
  id: 's1',
  userId: 'tester',
  date: '2026-09-05T10:00:00.000Z',
  totalDurationSeconds: 600,
  exercises: [{ name: 'Squat', reps: 12, durationSeconds: 60, feedback: [] }],
};

// Coach notes are the app's only durable memory of what a client TELLS the
// coach — everything else it knows comes from rows it can query. If they stop
// reaching the opening context, the coach silently forgets injuries and
// preferences the moment they scroll out of the 12-turn window.
describe('buildSeedContext', () => {
  it('puts coach notes in front of the agent', () => {
    const seed = buildSeedContext(profile, [session], 'Left shoulder pain on overhead press. Vegetarian.');

    expect(seed).toContain('Left shoulder pain on overhead press');
    expect(seed).toContain('Vegetarian');
    expect(seed).toContain('earlier conversations');
  });

  it('omits the notes block entirely when there is nothing learned yet', () => {
    const seed = buildSeedContext(profile, [session], '');

    expect(seed).not.toContain('earlier conversations');
    expect(seed).toContain('Tester');
  });

  it('still includes the profile and recent sessions', () => {
    const seed = buildSeedContext(profile, [session], 'Vegetarian.');

    expect(seed).toContain('Build Muscle');
    expect(seed).toContain('Squat: 12 reps');
    expect(seed).toContain('stale snapshot');
  });

  it('tells the agent to use its tools when no profile was sent', () => {
    expect(buildSeedContext(undefined, undefined, '')).toContain('call get_user_profile');
  });
});
