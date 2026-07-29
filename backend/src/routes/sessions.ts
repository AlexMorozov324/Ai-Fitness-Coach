import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { getDb } from '../db/client';
import { WorkoutSession, WorkoutProgram } from '../types';
import { autoRegulate } from '../services/autoRegulate';
import { generateDebrief } from '../services/aiService';
import { notifyUser } from '../services/telegram';

const SESSION_MILESTONES = [1, 10, 25, 50, 100, 200];
const STREAK_MILESTONES  = [7, 30, 60, 100];

function checkStreakDays(userId: number): number {
  const db = getDb();
  const rows = db.prepare(
    "SELECT DISTINCT date(date) AS d FROM workout_sessions WHERE user_id = ? ORDER BY d DESC"
  ).all(userId) as Array<{ d: string }>;
  let streak = 0;
  let expected = new Date();
  expected.setHours(0, 0, 0, 0);
  for (const { d } of rows) {
    const sessionDay = new Date(d);
    const diff = Math.round((expected.getTime() - sessionDay.getTime()) / 86400000);
    if (diff > 1) break;
    streak++;
    expected = sessionDay;
  }
  return streak;
}

function checkAndNotifyMilestones(userId: number, session: WorkoutSession): void {
  const db = getDb();
  const totalSessions = (db.prepare('SELECT COUNT(*) AS cnt FROM workout_sessions WHERE user_id = ?')
    .get(userId) as { cnt: number }).cnt;

  // Session count milestones
  if (SESSION_MILESTONES.includes(totalSessions)) {
    const messages: Record<number, string> = {
      1:   "🎉 First session logged! Every journey starts with a single step — you've taken yours. Let's build on this!",
      10:  "🔟 10 sessions done! You've built a real habit. Most people quit before this point — you didn't. Keep going!",
      25:  "💪 25 sessions! A full month of consistent work. You're not just working out anymore — you're an athlete.",
      50:  "🏅 50 sessions! Halfway to 100 and you haven't looked back. The progress you've made is real and it shows.",
      100: "🏆 100 SESSIONS! That's elite-level commitment. You've earned every rep. This is who you are now.",
      200: "🌟 200 sessions. Honestly, you're an inspiration. This level of consistency is something most people only dream about.",
    };
    notifyUser(userId, messages[totalSessions] || `🎉 ${totalSessions} sessions done! Keep crushing it!`);
  }

  // Streak milestones
  const streak = checkStreakDays(userId);
  if (STREAK_MILESTONES.includes(streak)) {
    const msgs: Record<number, string> = {
      7:   "🔥 7-day streak! A full week without missing a day. Your consistency is your superpower.",
      30:  "📅 30-day streak! One month straight. That kind of discipline changes bodies AND minds.",
      60:  "⚡ 60-day streak! Two months without breaking the chain. This is genuinely rare — be proud.",
      100: "💯 100-day streak! You've basically made working out as automatic as breathing. Incredible.",
    };
    notifyUser(userId, msgs[streak] || `🔥 ${streak}-day streak! On fire!`);
  }

  // Personal best broken
  const prevSessions = db.prepare(
    'SELECT exercises FROM workout_sessions WHERE user_id = ? AND id != ? ORDER BY date DESC LIMIT 20'
  ).all(userId, session.id) as Array<{ exercises: string }>;

  const prevBests: Record<string, number> = {};
  for (const row of prevSessions) {
    const exs = JSON.parse(row.exercises) as Array<{ name: string; reps: number }>;
    for (const e of exs) {
      if (!prevBests[e.name] || e.reps > prevBests[e.name]) prevBests[e.name] = e.reps;
    }
  }

  for (const ex of session.exercises) {
    if (ex.reps > 0 && (!prevBests[ex.name] || ex.reps > prevBests[ex.name])) {
      notifyUser(userId,
        `🥇 New personal best! ${ex.reps} reps of ${ex.name} in a single set — that's your new record. You're getting stronger!`
      );
      break; // only notify once per session to avoid spam
    }
  }
}

export const sessionsRouter = Router();
sessionsRouter.use(authMiddleware);

sessionsRouter.get('/', (req: AuthRequest, res: Response) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM workout_sessions WHERE user_id = ? ORDER BY date DESC')
    .all(req.user!.userId) as Record<string, unknown>[];

  const sessions: WorkoutSession[] = rows.map((row) => ({
    id: row.id as string,
    userId: req.user!.username,
    date: row.date as string,
    totalDurationSeconds: row.total_duration_seconds as number,
    programName: (row.program_name as string) || undefined,
    exercises: JSON.parse((row.exercises as string) || '[]'),
  }));

  res.json(sessions);
});

sessionsRouter.post('/', async (req: AuthRequest, res: Response, next) => {
  try {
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

    // Milestone check (non-blocking — never delays the response)
    setImmediate(() => { try { checkAndNotifyMilestones(req.user!.userId, { ...session, id }); } catch {} });

    // Load the 3 most-recent sessions for auto-regulation (including the one just saved)
    const recentRows = db
      .prepare('SELECT * FROM workout_sessions WHERE user_id = ? ORDER BY date DESC LIMIT 3')
      .all(req.user!.userId) as Record<string, unknown>[];

    const recentSessions: WorkoutSession[] = recentRows.map((row) => ({
      id: row.id as string,
      userId: req.user!.username,
      date: row.date as string,
      totalDurationSeconds: row.total_duration_seconds as number,
      programName: (row.program_name as string) || undefined,
      exercises: JSON.parse((row.exercises as string) || '[]'),
    }));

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
    const today = new Date().toISOString().slice(0, 10);
    const checkinRow = db
      .prepare('SELECT * FROM daily_checkins WHERE user_id = ? AND date = ?')
      .get(req.user!.userId, today) as Record<string, unknown> | undefined;

    const checkin = checkinRow
      ? {
          sleepQuality: checkinRow.sleep_quality as number,
          energyLevel: checkinRow.energy_level as number,
          soreness: checkinRow.soreness_level as number,
          notes: (checkinRow.notes as string) || undefined,
        }
      : null;

    const previousSession = recentSessions.find((s) => s.id !== id) ?? null;

    // Generate AI debrief (fire-and-forget safe — errors don't block the response)
    let debrief = '';
    try {
      debrief = await generateDebrief(session, previousSession, checkin, adjustments);
    } catch {
      debrief = "Great session! You're making real progress. Keep it up!";
    }

    res.json({
      id,
      adjustments: adjustments.map(
        (a) => `${a.exerciseName}: ${a.oldReps} → ${a.newReps} reps (${a.reason})`,
      ),
      debrief,
    });
  } catch (err) {
    next(err);
  }
});
