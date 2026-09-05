import { getDb } from '../db/client';
import { WorkoutSession } from '../types';
import { rowToSession, today } from '../util';
import { MUSCLE_GROUPS } from './exercises';

export interface Analytics {
  totalSessions: number;
  currentStreak: number;
  maxStreak: number;
  /** Most reps ever done in a single set, per exercise. */
  personalBests: Record<string, number>;
  /** Reps per day, per exercise, oldest first. */
  exerciseHistory: Record<string, Array<{ date: string; reps: number }>>;
  weightLogs: Array<{ date: string; weight_kg: number }>;
  recentSessions: WorkoutSession[];
  /** Reps per muscle group since Monday of the current week. */
  weeklyMuscleGroups: Record<string, number>;
}

/** Monday of the current week as YYYY-MM-DD. */
function startOfWeek(): string {
  const now = new Date();
  const dayOfWeek = now.getDay(); // 0 = Sunday
  const monday = new Date(now);
  monday.setDate(now.getDate() - (dayOfWeek === 0 ? 6 : dayOfWeek - 1));
  monday.setHours(0, 0, 0, 0);
  return monday.toISOString().slice(0, 10);
}

/**
 * Consecutive days trained, counting back from today (or yesterday, so a streak
 * isn't reported as broken before the user has had a chance to train today).
 */
export function currentStreak(sortedDays: string[]): number {
  const days = new Set(sortedDays);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  let cursor = days.has(today()) ? today() : days.has(yesterday) ? yesterday : null;
  if (!cursor) return 0;

  let streak = 1;
  const day = new Date(cursor);
  for (;;) {
    day.setDate(day.getDate() - 1);
    cursor = day.toISOString().slice(0, 10);
    if (!days.has(cursor)) return streak;
    streak++;
  }
}

/** Longest run of consecutive training days ever. */
function longestStreak(sortedDays: string[]): number {
  let longest = 0;
  let run = 0;
  let previous = '';
  for (const day of sortedDays) {
    const isConsecutive =
      previous && (new Date(day).getTime() - new Date(previous).getTime()) / 86400000 === 1;
    run = isConsecutive ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = day;
  }
  return longest;
}

/**
 * Every derived training statistic, computed from the user's full session
 * history. Single source of truth: the analytics route and the agent's
 * get_analytics tool both call this, so they can never disagree.
 *
 * `username` only populates WorkoutSession.userId on the returned sessions;
 * callers that ignore recentSessions can leave it out.
 */
export function computeAnalytics(userId: number, username = ''): Analytics {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM workout_sessions WHERE user_id = ? ORDER BY date ASC')
    .all(userId) as Record<string, unknown>[];
  const sessions = rows.map((row) => rowToSession(row, username));

  const trainingDays = [...new Set(sessions.map((s) => s.date.slice(0, 10)))].sort();
  const streak = currentStreak(trainingDays);

  const personalBests: Record<string, number> = {};
  const exerciseHistory: Analytics['exerciseHistory'] = {};
  const weeklyMuscleGroups: Record<string, number> = {};
  const mondayStr = startOfWeek();

  for (const session of sessions) {
    const day = session.date.slice(0, 10);
    const repsPerExercise: Record<string, number> = {};

    for (const exercise of session.exercises) {
      if (!personalBests[exercise.name] || exercise.reps > personalBests[exercise.name]) {
        personalBests[exercise.name] = exercise.reps;
      }
      repsPerExercise[exercise.name] = (repsPerExercise[exercise.name] || 0) + exercise.reps;

      if (day >= mondayStr) {
        for (const muscle of MUSCLE_GROUPS[exercise.name] ?? []) {
          weeklyMuscleGroups[muscle] = (weeklyMuscleGroups[muscle] ?? 0) + exercise.reps;
        }
      }
    }

    for (const [name, reps] of Object.entries(repsPerExercise)) {
      (exerciseHistory[name] ??= []).push({ date: day, reps });
    }
  }

  const weightLogs = db
    .prepare('SELECT date, weight_kg FROM body_weight_logs WHERE user_id = ? ORDER BY date ASC')
    .all(userId) as Array<{ date: string; weight_kg: number }>;

  return {
    totalSessions: sessions.length,
    currentStreak: streak,
    maxStreak: Math.max(longestStreak(trainingDays), streak),
    personalBests,
    exerciseHistory,
    weightLogs,
    recentSessions: sessions.slice(-10).reverse(),
    weeklyMuscleGroups,
  };
}
