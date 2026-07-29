import type Database from 'better-sqlite3';
import { getDb, initDb, __resetDbForTests } from '../../db/client';

/**
 * Gives the calling test file a brand-new, isolated in-memory SQLite database
 * with the real schema applied. Call from beforeEach so every test starts
 * from a clean slate — no shared state, no leftover rows between tests, and
 * never touches the real gym_trainer.db file on disk.
 */
export function freshTestDb(): Database.Database {
  process.env.DB_PATH = ':memory:';
  __resetDbForTests();
  initDb();
  return getDb();
}

export interface SeedUserOptions {
  username?: string;
  displayName?: string;
  goals?: string;
  fitnessLevel?: string;
  medicalIssues?: string | null;
  availableEquipment?: string;
  currentProgram?: object | null;
  trainingDays?: string | null;
}

/**
 * Inserts a user + profile row, mirroring what routes/auth.ts does on
 * registration. Returns the new numeric user id used by every agent tool.
 */
export function seedUser(db: Database.Database, opts: SeedUserOptions = {}): number {
  const username = opts.username ?? `test_user_${Math.random().toString(36).slice(2, 8)}`;
  const info = db
    .prepare('INSERT INTO users (username, display_name, password_hash) VALUES (?, ?, ?)')
    .run(username, opts.displayName ?? 'Test User', 'not-a-real-hash');
  const userId = info.lastInsertRowid as number;

  db.prepare(
    `INSERT INTO profiles
       (user_id, goals, fitness_level, medical_issues, available_equipment, current_program, training_days)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    userId,
    opts.goals ?? 'Build muscle',
    opts.fitnessLevel ?? 'Intermediate',
    opts.medicalIssues ?? null,
    opts.availableEquipment ?? 'Bodyweight only',
    opts.currentProgram ? JSON.stringify(opts.currentProgram) : null,
    opts.trainingDays ?? null,
  );

  return userId;
}

/** Inserts a raw workout_sessions row for fixture setup (bypasses the API). */
export function seedSession(
  db: Database.Database,
  userId: number,
  opts: {
    id?: string;
    date: string;
    exercises: Array<{ name: string; reps: number; targetReps?: number; feedback?: string[] }>;
    durationSeconds?: number;
    programName?: string;
  },
): void {
  db.prepare(
    `INSERT INTO workout_sessions (id, user_id, date, total_duration_seconds, program_name, exercises)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    opts.id ?? `sess_${Math.random().toString(36).slice(2, 10)}`,
    userId,
    opts.date,
    opts.durationSeconds ?? 600,
    opts.programName ?? null,
    JSON.stringify(
      opts.exercises.map((e) => ({ feedback: [], setNumber: 1, ...e })),
    ),
  );
}
