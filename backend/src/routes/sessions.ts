import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { asyncHandler } from '../middleware/asyncHandler';
import { getDb } from '../db/client';
import { WorkoutSession, WorkoutProgram } from '../types';
import { autoRegulate } from '../services/autoRegulate';
import { generateDebrief } from '../services/aiService';
import { computeAnalytics } from '../services/analytics';
import { loadProfile, rowToSession, today } from '../util';

export const sessionsRouter = Router();
sessionsRouter.use(authMiddleware);

sessionsRouter.get('/', (req: AuthRequest, res: Response) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM workout_sessions WHERE user_id = ? ORDER BY date DESC')
    .all(req.user!.userId) as Record<string, unknown>[];

  res.json(rows.map((row) => rowToSession(row, req.user!.username)));
});

sessionsRouter.post('/', asyncHandler(async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const session = req.body as WorkoutSession;

  if (!session || typeof session !== 'object' || (session.exercises != null && !Array.isArray(session.exercises))) {
    res.status(400).json({ error: 'Invalid session payload' });
    return;
  }

  const id = crypto.randomUUID();

  db.prepare(`
    INSERT INTO workout_sessions (id, user_id, date, total_duration_seconds, program_name, exercises)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    id,
    req.user!.userId,
    session.date || new Date().toISOString(),
    session.totalDurationSeconds || 0,
    session.programName || null,
    JSON.stringify(session.exercises || []),
  );

  // Load the 3 most-recent sessions for auto-regulation (including the one just saved)
  const recentRows = db
    .prepare('SELECT * FROM workout_sessions WHERE user_id = ? ORDER BY date DESC LIMIT 3')
    .all(req.user!.userId) as Record<string, unknown>[];

  const recentSessions: WorkoutSession[] = recentRows.map((row) =>
    rowToSession(row, req.user!.username),
  );

  // Load active program for auto-regulation
  const profileRow = db
    .prepare('SELECT current_program FROM profiles WHERE user_id = ?')
    .get(req.user!.userId) as { current_program: string | null } | undefined;

  let adjustments: ReturnType<typeof autoRegulate>['adjustments'] = [];

  if (profileRow?.current_program) {
    const currentProgram = JSON.parse(profileRow.current_program) as WorkoutProgram;
    const { program: adjustedProgram, adjustments: adj } = autoRegulate(currentProgram, recentSessions);
    adjustments = adj;

    if (adj.length > 0) {
      db.prepare(`
        UPDATE profiles SET
          current_program = ?,
          updated_at = datetime('now')
        WHERE user_id = ?
      `).run(JSON.stringify(adjustedProgram), req.user!.userId);
    }
  }

  // Load today's check-in for the debrief
  const checkinRow = db
    .prepare('SELECT * FROM daily_checkins WHERE user_id = ? AND date = ?')
    .get(req.user!.userId, today()) as Record<string, unknown> | undefined;

  const checkin = checkinRow
    ? {
        sleepQuality: checkinRow.sleep_quality as number,
        energyLevel: checkinRow.energy_level as number,
        soreness: checkinRow.soreness_level as number,
        notes: (checkinRow.notes as string) || undefined,
      }
    : null;

  const previousSessions = recentSessions.filter((s) => s.id !== id);

  // Everything the debrief needs beyond the session itself comes from the one
  // analytics function the whole app shares, so the coach's "new PR" and the
  // Analytics page can never claim different things.
  const stats = computeAnalytics(req.user!.userId, req.user!.username);
  const profile = loadProfile(req.user!.userId);

  // A PR is today's best set beating the best of every OTHER session. The
  // all-time bests already include today, so compare against the rest.
  const bestBefore: Record<string, number> = {};
  for (const past of previousSessions) {
    for (const exercise of past.exercises) {
      bestBefore[exercise.name] = Math.max(bestBefore[exercise.name] ?? 0, exercise.reps);
    }
  }
  const personalBests = Object.entries(
    (session.exercises ?? []).reduce((best: Record<string, number>, e) => {
      best[e.name] = Math.max(best[e.name] ?? 0, e.reps);
      return best;
    }, {}),
  )
    // Only a beat of an EXISTING best counts. On the first ever session of an
    // exercise there is nothing to beat, and "a new PB, up from 0" reads as noise.
    .filter(([name, reps]) => reps > 0 && (bestBefore[name] ?? 0) > 0 && reps > bestBefore[name] && reps >= (stats.personalBests[name] ?? 0))
    .map(([exercise, reps]) => ({ exercise, reps, previousBest: bestBefore[exercise] ?? 0 }));

  // Generate AI debrief (errors don't block the response)
  let debrief = '';
  try {
    debrief = await generateDebrief(session, {
      previousSessions,
      checkin,
      adjustments,
      goal: profile?.goals || undefined,
      currentStreak: stats.currentStreak,
      personalBests,
    });
  } catch {
    debrief = "Session saved. Couldn't reach the coach for a debrief this time.";
  }

  res.json({
    id,
    adjustments: adjustments.map(
      (a) => `${a.exerciseName}: ${a.oldReps} → ${a.newReps} reps (${a.reason})`,
    ),
    debrief,
  });
}));
