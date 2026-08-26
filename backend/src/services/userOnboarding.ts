import { getDb } from '../db/client';

/**
 * User creation + onboarding seeding.
 *
 * A new user's starting body weight has to land in two places: profiles.weight
 * (shown in the UI, feeds nutrition targets) and body_weight_logs (the all-time
 * weight history behind the trend chart, /api/analytics, and the agent's
 * get_weight_trend tool). Seeding the log at signup means a brand-new user's
 * progress chart has a real starting point instead of beginning at their first
 * manual weigh-in weeks later.
 *
 * All three writes happen in one transaction so a failure can never leave a
 * user row without a profile, or a profile without its seed weight.
 */

export const ONBOARDING_SOURCE = 'onboarding';

export interface CreateUserInput {
  username: string;
  displayName: string;
  passwordHash: string;
  /** Starting body weight in kg. Omit to skip weight seeding entirely. */
  onboardingWeightKg?: number;
  /** ISO 8601 date (or timestamp) the weight was measured. Defaults to today. */
  onboardingDate?: string;
}

/**
 * Accepts 'YYYY-MM-DD' or a full ISO 8601 timestamp and returns the calendar
 * day, which is the format every other date column in this schema uses.
 * Returns null for anything unparseable or impossible (e.g. 2026-02-31).
 */
export function normalizeIsoDate(value: string): string | null {
  const day = value.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const parsed = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  // Date rolls 2026-02-31 forward into March — reject rather than silently shift.
  if (parsed.toISOString().slice(0, 10) !== day) return null;
  return day;
}

/** A plausible human body weight in kg. Rejects 0, negatives, NaN and typos. */
export function isValidWeightKg(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 500;
}

/**
 * Creates the user, their profile, and — when an onboarding weight is given —
 * their first body_weight_logs entry, atomically. Returns the new user id.
 *
 * Throws if the username is taken (UNIQUE constraint); the transaction rolls
 * back so no partial rows survive.
 */
export function createUserWithOnboarding(input: CreateUserInput): number {
  const db = getDb();

  const create = db.transaction((data: CreateUserInput): number => {
    const userId = db
      .prepare('INSERT INTO users (username, display_name, password_hash) VALUES (?, ?, ?)')
      .run(data.username, data.displayName, data.passwordHash).lastInsertRowid as number;

    const weightKg = data.onboardingWeightKg;
    const hasWeight = isValidWeightKg(weightKg);

    db.prepare('INSERT INTO profiles (user_id, weight) VALUES (?, ?)').run(
      userId,
      hasWeight ? `${weightKg}kg` : null,
    );

    if (hasWeight) {
      const date =
        (data.onboardingDate && normalizeIsoDate(data.onboardingDate)) ||
        new Date().toISOString().slice(0, 10);

      // Upsert rather than insert: an import or a retried signup could already
      // have written this day, and the history must not gain a duplicate.
      db.prepare(
        `INSERT INTO body_weight_logs (user_id, date, weight_kg, source)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, date) DO UPDATE SET
           weight_kg = excluded.weight_kg,
           source    = excluded.source`,
      ).run(userId, date, weightKg, ONBOARDING_SOURCE);

      console.log(
        `[Onboarding] Seeded initial weight: ${weightKg} kg on ${date} for user_id=${userId} (source=${ONBOARDING_SOURCE})`,
      );
    }

    return userId;
  });

  return create(input);
}
