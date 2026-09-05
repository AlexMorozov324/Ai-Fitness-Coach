import { describe, it, expect, beforeEach } from 'vitest';
import type Database from 'better-sqlite3';
import { computeAnalytics, currentStreak } from './analytics';
import { freshTestDb, seedUser, seedSession } from '../test/helpers/testDb';

const daysAgo = (n: number): string =>
  new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

let db: Database.Database;
let userId: number;

beforeEach(() => {
  db = freshTestDb();
  userId = seedUser(db);
});

// This module is the single source of truth behind both the analytics route
// and the agent's get_analytics tool, so a break here breaks two callers.
describe('currentStreak', () => {
  it('counts back from today', () => {
    expect(currentStreak([daysAgo(2), daysAgo(1), daysAgo(0)])).toBe(3);
  });

  it('still counts a streak that ends yesterday', () => {
    expect(currentStreak([daysAgo(2), daysAgo(1)])).toBe(2);
  });

  it('is zero once two days have been missed', () => {
    expect(currentStreak([daysAgo(3), daysAgo(2)])).toBe(0);
  });

  it('is zero with no training days', () => {
    expect(currentStreak([])).toBe(0);
  });
});

describe('computeAnalytics', () => {
  it('reports personal bests, history and muscle groups', () => {
    seedSession(db, userId, { date: daysAgo(1), exercises: [{ name: 'Squat', reps: 8 }] });
    seedSession(db, userId, {
      date: daysAgo(0),
      exercises: [
        { name: 'Squat', reps: 12 },
        { name: 'Squat', reps: 5 },
        { name: 'PushUp', reps: 20 },
      ],
    });

    const stats = computeAnalytics(userId);

    expect(stats.totalSessions).toBe(2);
    expect(stats.currentStreak).toBe(2);
    expect(stats.maxStreak).toBe(2);
    // Best single set, not the session total
    expect(stats.personalBests).toEqual({ Squat: 12, PushUp: 20 });
    // Reps summed per day, per exercise
    expect(stats.exerciseHistory.Squat).toEqual([
      { date: daysAgo(1), reps: 8 },
      { date: daysAgo(0), reps: 17 },
    ]);
    expect(stats.weeklyMuscleGroups.Chest).toBe(20);
  });

  it('counts the longest past streak even after it is broken', () => {
    for (const n of [10, 9, 8]) {
      seedSession(db, userId, { date: daysAgo(n), exercises: [{ name: 'Squat', reps: 5 }] });
    }
    const stats = computeAnalytics(userId);
    expect(stats.currentStreak).toBe(0);
    expect(stats.maxStreak).toBe(3);
  });

  it('returns empty stats for a user with no sessions', () => {
    const stats = computeAnalytics(userId);
    expect(stats).toMatchObject({
      totalSessions: 0,
      currentStreak: 0,
      maxStreak: 0,
      personalBests: {},
      weeklyMuscleGroups: {},
    });
  });
});
