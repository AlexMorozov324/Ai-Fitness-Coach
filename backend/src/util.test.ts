import { describe, it, expect, beforeEach } from 'vitest';
import type Database from 'better-sqlite3';
import { latestLoggedWeight, loadProfile, parseWeightKg, recordWeight, today } from './util';
import { buildTools } from './services/agentTools';
import { freshTestDb, seedUser } from './test/helpers/testDb';

let db: Database.Database;
let userId: number;

beforeEach(() => {
  db = freshTestDb();
  userId = seedUser(db);
});

const loggedWeight = (): number | undefined =>
  (db
    .prepare('SELECT weight_kg FROM body_weight_logs WHERE user_id = ? ORDER BY date DESC LIMIT 1')
    .get(userId) as { weight_kg: number } | undefined)?.weight_kg;

describe('parseWeightKg', () => {
  it('reads a weight out of the text the profile stores', () => {
    expect(parseWeightKg('80kg')).toBe(80);
    expect(parseWeightKg('80 kg')).toBe(80);
    expect(parseWeightKg('80')).toBe(80);
    expect(parseWeightKg('79.5kg')).toBe(79.5);
  });

  it('rejects junk and implausible values rather than corrupting the log', () => {
    expect(parseWeightKg(undefined)).toBeNull();
    expect(parseWeightKg('')).toBeNull();
    expect(parseWeightKg('heavy')).toBeNull();
    expect(parseWeightKg('5kg')).toBeNull();     // below a plausible human weight
    expect(parseWeightKg('900kg')).toBeNull();   // above it
  });
});

// Body weight lives in two places (the log powers the chart and the coach's
// trend tool; profiles.weight is the text the AI prompts read). They used to
// drift because each writer updated only one. These tests exist to make sure
// every writer keeps them equal — that is the whole safety net for the design.
describe('body weight stays in sync across every writer', () => {
  it('recordWeight writes both stores', () => {
    recordWeight(userId, 82.5);

    expect(loggedWeight()).toBe(82.5);
    expect(loadProfile(userId)?.weight).toBe('82.5kg');
  });

  it('the agent log_weight tool keeps the profile in step', async () => {
    const { tools } = buildTools(userId);
    const logWeight = tools.find((t) => t.name === 'log_weight');

    await logWeight.invoke({ weightKg: 77.4 });

    expect(loggedWeight()).toBe(77.4);
    expect(loadProfile(userId)?.weight).toBe('77.4kg');
  });

  it('the agent update_profile tool keeps the log in step', async () => {
    const { tools } = buildTools(userId);
    const updateProfile = tools.find((t) => t.name === 'update_profile');

    await updateProfile.invoke({ weight: '75kg' });

    expect(loadProfile(userId)?.weight).toBe('75kg');
    expect(loggedWeight()).toBe(75);
  });

  it('back-dating an old entry does not rewrite the current weight', () => {
    recordWeight(userId, 80);                    // today
    recordWeight(userId, 95, '2020-01-01');      // a historical entry

    // The log keeps both rows...
    expect(db.prepare('SELECT COUNT(*) AS c FROM body_weight_logs WHERE user_id = ?').get(userId))
      .toEqual({ c: 2 });
    // ...but "what I weigh now" is untouched.
    expect(loadProfile(userId)?.weight).toBe('80kg');
  });

  it('re-logging the same day overwrites rather than duplicating', () => {
    recordWeight(userId, 80);
    recordWeight(userId, 79.2);

    const rows = db
      .prepare('SELECT date, weight_kg FROM body_weight_logs WHERE user_id = ?')
      .all(userId) as Array<{ date: string; weight_kg: number }>;

    expect(rows).toEqual([{ date: today(), weight_kg: 79.2 }]);
    expect(loadProfile(userId)?.weight).toBe('79.2kg');
  });
});

// The bug this pins: profiles.weight said 75kg while the newest measurement was
// 73kg, the agent read the profile, subtracted 1 for "I lost 1kg", and logged
// 74 — a GAIN against the last real weigh-in. Reads now come from the log, so
// the coach can never be handed two different numbers for the same fact.
describe('a stale profile weight cannot mislead the coach', () => {
  it('loadProfile reports the newest logged weight, not the stale column', () => {
    db.prepare("UPDATE profiles SET weight = '75kg' WHERE user_id = ?").run(userId);
    db.prepare('INSERT INTO body_weight_logs (user_id, date, weight_kg) VALUES (?, ?, ?)')
      .run(userId, '2026-09-01', 73);

    expect(latestLoggedWeight(userId)).toBe(73);
    expect(loadProfile(userId)?.weight).toBe('73kg');
  });

  it('falls back to the profile column when nothing has been logged', () => {
    db.prepare("UPDATE profiles SET weight = '80kg' WHERE user_id = ?").run(userId);

    expect(latestLoggedWeight(userId)).toBeNull();
    expect(loadProfile(userId)?.weight).toBe('80kg');
  });
});

describe('relative weight changes are applied by the server, not the model', () => {
  it('"I lost 1kg" subtracts from the last measurement', async () => {
    db.prepare("UPDATE profiles SET weight = '75kg' WHERE user_id = ?").run(userId);   // stale
    db.prepare('INSERT INTO body_weight_logs (user_id, date, weight_kg) VALUES (?, ?, ?)')
      .run(userId, '2026-09-01', 73);                                                   // the truth

    const { tools } = buildTools(userId);
    const logWeight = tools.find((t) => t.name === 'log_weight');
    const result = JSON.parse(await logWeight.invoke({ deltaKg: -1 }));

    expect(result.previous_weight_kg).toBe(73);
    expect(result.weight_kg).toBe(72);           // NOT 74, which is what the stale profile gave
    expect(loadProfile(userId)?.weight).toBe('72kg');
  });

  it('refuses a relative change when there is nothing to change from', async () => {
    const { tools } = buildTools(userId);
    const logWeight = tools.find((t) => t.name === 'log_weight');
    const result = JSON.parse(await logWeight.invoke({ deltaKg: -1 }));

    expect(result.success).toBe(false);
    expect(latestLoggedWeight(userId)).toBeNull();
  });

  it('still accepts an absolute weight', async () => {
    const { tools } = buildTools(userId);
    const logWeight = tools.find((t) => t.name === 'log_weight');
    const result = JSON.parse(await logWeight.invoke({ weightKg: 70.5 }));

    expect(result.weight_kg).toBe(70.5);
    expect(latestLoggedWeight(userId)).toBe(70.5);
  });
});
