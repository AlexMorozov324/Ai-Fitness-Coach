import { getDb } from './db/client';
import { FullProfile, WorkoutSession } from './types';

/** Today as YYYY-MM-DD — the format every `date` column in the schema uses. */
export const today = (): string => new Date().toISOString().slice(0, 10);

/** Maps a `workout_sessions` row to the shape the API and the AI prompts use. */
export function rowToSession(row: Record<string, unknown>, username: string): WorkoutSession {
  return {
    id: row.id as string,
    userId: username,
    date: row.date as string,
    totalDurationSeconds: row.total_duration_seconds as number,
    programName: (row.program_name as string) || undefined,
    exercises: JSON.parse((row.exercises as string) || '[]'),
  };
}

/** Loads a user's profile joined with their user row, or undefined if either is missing. */
export function loadProfile(userId: number): FullProfile | undefined {
  const db = getDb();
  const row = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(userId) as
    | Record<string, unknown>
    | undefined;
  // The weight log is the measurement record — it has dates, the profile column
  // does not. When they disagree (old rows written before both were kept in
  // step) the newest measurement wins, so the coach is never handed two
  // different numbers for the same fact and can't do arithmetic on a stale one.
  const latest = latestLoggedWeight(userId);
  const user = db
    .prepare('SELECT username, display_name FROM users WHERE id = ?')
    .get(userId) as { username: string; display_name: string } | undefined;
  if (!row || !user) return undefined;

  return {
    userId: user.username,
    displayName: user.display_name,
    age: (row.age as string) || '',
    height: (row.height as string) || '',
    weight: latest !== null ? `${latest}kg` : (row.weight as string) || '',
    fitnessLevel: (row.fitness_level as string) || '',
    medicalIssues: (row.medical_issues as string) || '',
    availableEquipment: (row.available_equipment as string) || '',
    timeCommitment: (row.time_commitment as string) || '',
    goals: (row.goals as string) || '',
    currentProgram: row.current_program
      ? JSON.parse(row.current_program as string)
      : undefined,
    lastAnalysisDate: (row.last_analysis_date as string) || new Date().toISOString(),
    aiNotes: (row.ai_notes as string) || '',
    trainingDays: (row.training_days as string) || '',
    dailyCalories: (row.daily_calories as number) || undefined,
    dailyProteinG: (row.daily_protein_g as number) || undefined,
    dailyCarbsG: (row.daily_carbs_g as number) || undefined,
    dailyFatG: (row.daily_fat_g as number) || undefined,
    programStartDate: (row.program_start_date as string) || undefined,
  };
}

/** Same as loadProfile, but throws — for callers that cannot proceed without one. */
export function requireProfile(userId: number): FullProfile {
  const profile = loadProfile(userId);
  if (!profile) throw new Error('Profile not found');
  return profile;
}

/** Reads the user's current coach notes (facts the AI extracted from chats). */
export function getAiNotes(userId: number): string {
  const row = getDb().prepare('SELECT ai_notes FROM profiles WHERE user_id = ?').get(userId) as
    | { ai_notes: string | null }
    | undefined;
  return row?.ai_notes || '';
}

/** Overwrites the user's coach notes. */
export function setAiNotes(userId: number, notes: string): void {
  getDb()
    .prepare("UPDATE profiles SET ai_notes = ?, updated_at = datetime('now') WHERE user_id = ?")
    .run(notes, userId);
}

const MIN_WEIGHT_KG = 20;
const MAX_WEIGHT_KG = 500;

/**
 * Reads a body weight out of free text — "80kg", "80 kg", "80" all give 80.
 * Returns null for anything outside a plausible human range, so a typo or a
 * stray number in a sentence can't overwrite a real weight.
 */
export function parseWeightKg(text: string | undefined): number | null {
  if (!text) return null;
  const match = text.match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const kg = parseFloat(match[1]);
  if (!Number.isFinite(kg) || kg < MIN_WEIGHT_KG || kg > MAX_WEIGHT_KG) return null;
  return kg;
}

/** The most recently measured weight in kg, or null if nothing is logged yet. */
export function latestLoggedWeight(userId: number): number | null {
  const row = getDb()
    .prepare('SELECT weight_kg FROM body_weight_logs WHERE user_id = ? ORDER BY date DESC LIMIT 1')
    .get(userId) as { weight_kg: number } | undefined;
  return row?.weight_kg ?? null;
}

/**
 * THE place body weight is written. Body weight lives in two stores — the
 * body_weight_logs time series (chart, trend tools) and profiles.weight (the
 * text the AI prompts read) — and they used to drift, because each writer
 * updated only the one it cared about. Every writer goes through here instead,
 * so the two cannot disagree.
 *
 * The profile is only touched for today or later: back-filling an old entry
 * must not rewrite what the user currently weighs.
 */
export function recordWeight(userId: number, weightKg: number, date = today()): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO body_weight_logs (user_id, date, weight_kg)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id, date) DO UPDATE SET weight_kg = excluded.weight_kg`,
    ).run(userId, date, weightKg);

    if (date >= today()) {
      db.prepare("UPDATE profiles SET weight = ?, updated_at = datetime('now') WHERE user_id = ?")
        .run(`${weightKg}kg`, userId);
    }
  })();
}
