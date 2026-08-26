import { describe, it, expect, beforeEach } from 'vitest';
import type Database from 'better-sqlite3';
import { createUserWithOnboarding, normalizeIsoDate, isValidWeightKg } from './userOnboarding';
import { freshTestDb } from '../test/helpers/testDb';

describe('normalizeIsoDate', () => {
  it('accepts a plain calendar day', () => {
    expect(normalizeIsoDate('2026-08-13')).toBe('2026-08-13');
  });

  it('reduces a full ISO 8601 timestamp to its calendar day', () => {
    expect(normalizeIsoDate('2026-08-13T21:45:00.000Z')).toBe('2026-08-13');
  });

  it('rejects impossible dates instead of silently rolling them forward', () => {
    expect(normalizeIsoDate('2026-02-31')).toBeNull();
  });

  it('rejects garbage', () => {
    expect(normalizeIsoDate('yesterday')).toBeNull();
    expect(normalizeIsoDate('13/08/2026')).toBeNull();
  });
});

describe('isValidWeightKg', () => {
  it('accepts plausible body weights', () => {
    expect(isValidWeightKg(82.5)).toBe(true);
  });

  it('rejects zero, negatives, absurd values and non-numbers', () => {
    expect(isValidWeightKg(0)).toBe(false);
    expect(isValidWeightKg(-70)).toBe(false);
    expect(isValidWeightKg(900)).toBe(false);
    expect(isValidWeightKg('82.5')).toBe(false);
    expect(isValidWeightKg(NaN)).toBe(false);
  });
});

describe('createUserWithOnboarding', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = freshTestDb();
  });

  const base = { username: 'newuser', displayName: 'New User', passwordHash: 'hash' };

  it('seeds the weight history with the onboarding weight, tagged as onboarding', () => {
    const userId = createUserWithOnboarding({
      ...base,
      onboardingWeightKg: 82.5,
      onboardingDate: '2026-08-13',
    });

    const row = db
      .prepare('SELECT date, weight_kg, source FROM body_weight_logs WHERE user_id = ?')
      .get(userId) as { date: string; weight_kg: number; source: string };

    expect(row).toEqual({ date: '2026-08-13', weight_kg: 82.5, source: 'onboarding' });
  });

  it('also records the weight on the profile', () => {
    const userId = createUserWithOnboarding({ ...base, onboardingWeightKg: 82.5 });

    const profile = db.prepare('SELECT weight FROM profiles WHERE user_id = ?').get(userId) as {
      weight: string;
    };

    expect(profile.weight).toBe('82.5kg');
  });

  it('accepts a full ISO 8601 timestamp and stores the calendar day', () => {
    const userId = createUserWithOnboarding({
      ...base,
      onboardingWeightKg: 70,
      onboardingDate: '2026-01-09T18:30:00.000Z',
    });

    const row = db
      .prepare('SELECT date FROM body_weight_logs WHERE user_id = ?')
      .get(userId) as { date: string };

    expect(row.date).toBe('2026-01-09');
  });

  it('falls back to today when no onboarding date is given', () => {
    const userId = createUserWithOnboarding({ ...base, onboardingWeightKg: 70 });

    const row = db
      .prepare('SELECT date FROM body_weight_logs WHERE user_id = ?')
      .get(userId) as { date: string };

    expect(row.date).toBe(new Date().toISOString().slice(0, 10));
  });

  it('creates no weight entry when no onboarding weight is given', () => {
    const userId = createUserWithOnboarding(base);

    const count = db
      .prepare('SELECT COUNT(*) AS n FROM body_weight_logs WHERE user_id = ?')
      .get(userId) as { n: number };

    expect(count.n).toBe(0);
  });

  it('upserts rather than duplicating when the day already has an entry', () => {
    const userId = createUserWithOnboarding({
      ...base,
      onboardingWeightKg: 82.5,
      onboardingDate: '2026-08-13',
    });

    // Simulate the import/retry edge case: the same day gets seeded again.
    db.prepare(
      `INSERT INTO body_weight_logs (user_id, date, weight_kg, source)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, date) DO UPDATE SET weight_kg = excluded.weight_kg`,
    ).run(userId, '2026-08-13', 80.0, 'onboarding');

    const rows = db
      .prepare('SELECT weight_kg FROM body_weight_logs WHERE user_id = ? AND date = ?')
      .all(userId, '2026-08-13') as Array<{ weight_kg: number }>;

    expect(rows).toHaveLength(1);
    expect(rows[0].weight_kg).toBe(80.0);
  });

  it('rolls back everything when user creation fails', () => {
    createUserWithOnboarding({ ...base, onboardingWeightKg: 82.5 });

    // Same username — the UNIQUE constraint aborts the second transaction.
    expect(() => createUserWithOnboarding({ ...base, onboardingWeightKg: 90 })).toThrow();

    const users = db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
    const weights = db.prepare('SELECT COUNT(*) AS n FROM body_weight_logs').get() as { n: number };

    expect(users.n).toBe(1);
    expect(weights.n).toBe(1);
  });
});
