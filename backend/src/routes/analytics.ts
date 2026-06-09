import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { getDb } from '../db/client';
import { WorkoutSession } from '../types';

const MUSCLE_GROUPS: Record<string, string[]> = {
  Squat:         ['Quads', 'Glutes', 'Hamstrings'],
  Lunge:         ['Quads', 'Glutes', 'Hamstrings'],
  PushUp:        ['Chest', 'Triceps', 'Shoulders'],
  ShoulderPress: ['Shoulders', 'Triceps'],
  BicepCurl:     ['Biceps'],
  LateralRaise:  ['Shoulders'],
};

export const analyticsRouter = Router();
analyticsRouter.use(authMiddleware);

analyticsRouter.get('/', (req: AuthRequest, res: Response) => {
  const db = getDb();
  const userId = req.user!.userId;

  // All sessions
  const rows = db
    .prepare('SELECT * FROM workout_sessions WHERE user_id = ? ORDER BY date ASC')
    .all(userId) as Record<string, unknown>[];

  const sessions: WorkoutSession[] = rows.map((row) => ({
    id: row.id as string,
    userId: req.user!.username,
    date: row.date as string,
    totalDurationSeconds: row.total_duration_seconds as number,
    programName: (row.program_name as string) || undefined,
    exercises: JSON.parse((row.exercises as string) || '[]'),
  }));

  // --- Streak ---
  const sessionDays = [...new Set(sessions.map((s) => s.date.slice(0, 10)))].sort();
  let streak = 0;
  let maxStreak = 0;
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

  if (sessionDays.length > 0) {
    // Current streak: count back from today or yesterday
    let check = sessionDays.includes(today) ? today : sessionDays.includes(yesterday) ? yesterday : null;
    if (check) {
      streak = 1;
      let prev = new Date(check);
      while (true) {
        prev.setDate(prev.getDate() - 1);
        const prevStr = prev.toISOString().slice(0, 10);
        if (sessionDays.includes(prevStr)) { streak++; } else { break; }
      }
    }
    // Max streak
    let cur = 1;
    for (let i = 1; i < sessionDays.length; i++) {
      const diff = (new Date(sessionDays[i]).getTime() - new Date(sessionDays[i - 1]).getTime()) / 86400000;
      if (diff === 1) { cur++; maxStreak = Math.max(maxStreak, cur); }
      else { cur = 1; }
    }
    maxStreak = Math.max(maxStreak, streak, cur);
  }

  // --- Personal bests (most reps in a single set per exercise) ---
  const personalBests: Record<string, number> = {};
  for (const s of sessions) {
    for (const e of s.exercises) {
      if (!personalBests[e.name] || e.reps > personalBests[e.name]) {
        personalBests[e.name] = e.reps;
      }
    }
  }

  // --- Exercise history (reps per session, per exercise) ---
  const exerciseHistory: Record<string, Array<{ date: string; reps: number }>> = {};
  for (const s of sessions) {
    const dateStr = s.date.slice(0, 10);
    const byExercise: Record<string, number> = {};
    for (const e of s.exercises) {
      byExercise[e.name] = (byExercise[e.name] || 0) + e.reps;
    }
    for (const [name, reps] of Object.entries(byExercise)) {
      if (!exerciseHistory[name]) exerciseHistory[name] = [];
      exerciseHistory[name].push({ date: dateStr, reps });
    }
  }

  // --- Weight logs ---
  const weightLogs = db
    .prepare('SELECT date, weight_kg FROM body_weight_logs WHERE user_id = ? ORDER BY date ASC')
    .all(userId) as Array<{ date: string; weight_kg: number }>;

  // --- Muscle groups trained this week (since Monday) ---
  const now = new Date();
  const dayOfWeek = now.getDay();
  const monday = new Date(now);
  monday.setDate(now.getDate() - (dayOfWeek === 0 ? 6 : dayOfWeek - 1));
  monday.setHours(0, 0, 0, 0);
  const mondayStr = monday.toISOString().slice(0, 10);

  const weeklyMuscleGroups: Record<string, number> = {};
  for (const s of sessions) {
    if (s.date.slice(0, 10) < mondayStr) continue;
    for (const e of s.exercises) {
      for (const muscle of (MUSCLE_GROUPS[e.name] ?? [])) {
        weeklyMuscleGroups[muscle] = (weeklyMuscleGroups[muscle] ?? 0) + e.reps;
      }
    }
  }

  res.json({
    totalSessions: sessions.length,
    currentStreak: streak,
    maxStreak,
    personalBests,
    exerciseHistory,
    weightLogs,
    recentSessions: sessions.slice(-10).reverse(),
    weeklyMuscleGroups,
  });
});
