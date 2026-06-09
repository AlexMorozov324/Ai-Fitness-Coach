import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import OpenAI from 'openai';
import { getDb } from '../db/client';
import { autoRegulate } from './autoRegulate';
import { calculateNutritionTargets } from './aiService';
import { WorkoutProgram, WorkoutSession, UserProfile } from '../types';

const EXERCISE_ENUM = [
  'Squat',
  'PushUp',
  'ShoulderPress',
  'Lunge',
  'BicepCurl',
  'LateralRaise',
  'TricepDip',
] as const;

const programExerciseSchema = z.object({
  name: z.enum(EXERCISE_ENUM).describe(
    'Must be exactly one of the seven camera-trackable exercises. No other names allowed.',
  ),
  sets: z.number().int().positive(),
  reps: z.number().int().positive(),
  restSeconds: z.number().int().nonnegative(),
  coachNotes: z.string().describe('Short coaching cue for this exercise.'),
});

const MUSCLE_GROUPS: Record<string, string[]> = {
  Squat: ['Quads', 'Glutes', 'Hamstrings'],
  Lunge: ['Quads', 'Glutes', 'Hamstrings'],
  PushUp: ['Chest', 'Triceps', 'Shoulders'],
  ShoulderPress: ['Shoulders', 'Triceps'],
  BicepCurl: ['Biceps'],
  LateralRaise: ['Shoulders'],
  TricepDip: ['Triceps', 'Chest'],
};

export interface ToolBundle {
  // LangGraph's createReactAgent accepts any structured tool; loose type avoids deep generic noise.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools: any[];
  getSavedProgram: () => WorkoutProgram | undefined;
}

const today = (): string => new Date().toISOString().slice(0, 10);

function loadProfile(userId: number): UserProfile & {
  aiNotes?: string;
  trainingDays?: string;
  dailyCalories?: number;
  dailyProteinG?: number;
  dailyCarbsG?: number;
  dailyFatG?: number;
  programStartDate?: string;
} {
  const db = getDb();
  const row = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(userId) as
    | Record<string, unknown>
    | undefined;
  const user = db
    .prepare('SELECT username, display_name FROM users WHERE id = ?')
    .get(userId) as { username: string; display_name: string } | undefined;
  if (!row || !user) throw new Error('Profile not found');

  return {
    userId: user.username,
    displayName: user.display_name,
    age: (row.age as string) || '',
    height: (row.height as string) || '',
    weight: (row.weight as string) || '',
    fitnessLevel: (row.fitness_level as string) || 'Beginner',
    medicalIssues: (row.medical_issues as string) || '',
    availableEquipment: (row.available_equipment as string) || 'Bodyweight only',
    timeCommitment: (row.time_commitment as string) || '',
    goals: (row.goals as string) || '',
    currentProgram: row.current_program
      ? (JSON.parse(row.current_program as string) as WorkoutProgram)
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

export function buildTools(userId: number): ToolBundle {
  let savedProgram: WorkoutProgram | undefined;
  const db = getDb();

  // ─── READ TOOLS ─────────────────────────────────────────────────────────────

  const get_user_profile = tool(
    async () => {
      const p = loadProfile(userId);
      return JSON.stringify({
        displayName: p.displayName,
        age: p.age,
        height: p.height,
        weight: p.weight,
        fitnessLevel: p.fitnessLevel,
        medicalIssues: p.medicalIssues,
        availableEquipment: p.availableEquipment,
        timeCommitment: p.timeCommitment,
        trainingDays: p.trainingDays,
        goals: p.goals,
        aiNotes: p.aiNotes,
        currentProgram: p.currentProgram ?? null,
        nutritionTargets: p.dailyCalories
          ? {
              calories: p.dailyCalories,
              proteinG: p.dailyProteinG,
              carbsG: p.dailyCarbsG,
              fatG: p.dailyFatG,
            }
          : null,
        programStartDate: p.programStartDate ?? null,
      });
    },
    {
      name: 'get_user_profile',
      description:
        "Returns the user's complete profile: name, age, weight, fitness level, medical issues, equipment, goals, training days, AI coach notes (extracted facts), current active workout program, and daily nutrition targets.",
      schema: z.object({}),
    },
  );

  const get_nutrition_today = tool(
    async () => {
      const date = today();
      const meals = db
        .prepare(
          'SELECT id, meal_description, calories, protein_g, carbs_g, fat_g FROM nutrition_logs WHERE user_id = ? AND date = ? ORDER BY created_at ASC',
        )
        .all(userId, date) as Array<{
        id: number;
        meal_description: string;
        calories: number | null;
        protein_g: number | null;
        carbs_g: number | null;
        fat_g: number | null;
      }>;
      const totals = meals.reduce(
        (acc, m) => ({
          calories: acc.calories + (m.calories || 0),
          protein_g: acc.protein_g + (m.protein_g || 0),
          carbs_g: acc.carbs_g + (m.carbs_g || 0),
          fat_g: acc.fat_g + (m.fat_g || 0),
        }),
        { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 },
      );
      const targets = db
        .prepare(
          'SELECT daily_calories, daily_protein_g, daily_carbs_g, daily_fat_g FROM profiles WHERE user_id = ?',
        )
        .get(userId) as
        | {
            daily_calories: number | null;
            daily_protein_g: number | null;
            daily_carbs_g: number | null;
            daily_fat_g: number | null;
          }
        | undefined;
      return JSON.stringify({
        date,
        meals,
        totals: {
          calories: Math.round(totals.calories),
          protein_g: Math.round(totals.protein_g),
          carbs_g: Math.round(totals.carbs_g),
          fat_g: Math.round(totals.fat_g),
        },
        targets: targets?.daily_calories
          ? {
              calories: targets.daily_calories,
              protein_g: targets.daily_protein_g,
              carbs_g: targets.daily_carbs_g,
              fat_g: targets.daily_fat_g,
            }
          : null,
        remaining: targets?.daily_calories
          ? {
              calories: Math.round(targets.daily_calories - totals.calories),
              protein_g: Math.round((targets.daily_protein_g ?? 0) - totals.protein_g),
              carbs_g: Math.round((targets.daily_carbs_g ?? 0) - totals.carbs_g),
              fat_g: Math.round((targets.daily_fat_g ?? 0) - totals.fat_g),
            }
          : null,
      });
    },
    {
      name: 'get_nutrition_today',
      description:
        "Returns today's logged meals (each with its id) plus summed totals vs the user's daily macro targets. Use this when the user asks what they ate, calories left, or protein remaining.",
      schema: z.object({}),
    },
  );

  const get_nutrition_history = tool(
    async ({ days }: { days: number }) => {
      const safe = Math.max(1, Math.min(30, Math.round(days)));
      const rows = db
        .prepare(
          `SELECT date,
                  SUM(calories)  AS calories,
                  SUM(protein_g) AS protein_g,
                  SUM(carbs_g)   AS carbs_g,
                  SUM(fat_g)     AS fat_g
           FROM nutrition_logs
           WHERE user_id = ? AND date >= date('now', '-' || ? || ' days')
           GROUP BY date
           ORDER BY date ASC`,
        )
        .all(userId, safe);
      return JSON.stringify({ days: safe, rows });
    },
    {
      name: 'get_nutrition_history',
      description:
        'Returns daily calorie and macro totals for the last N days (1-30). Use to spot trends.',
      schema: z.object({
        days: z.number().int().min(1).max(30).describe('Number of past days, max 30.'),
      }),
    },
  );

  const get_recent_sessions = tool(
    async ({ limit }: { limit: number }) => {
      const safe = Math.max(1, Math.min(10, Math.round(limit)));
      const rows = db
        .prepare(
          'SELECT id, date, total_duration_seconds, program_name, exercises FROM workout_sessions WHERE user_id = ? ORDER BY date DESC LIMIT ?',
        )
        .all(userId, safe) as Array<{
        id: string;
        date: string;
        total_duration_seconds: number;
        program_name: string | null;
        exercises: string;
      }>;
      const sessions = rows.map((r) => ({
        id: r.id,
        date: r.date,
        durationSeconds: r.total_duration_seconds,
        programName: r.program_name,
        exercises: JSON.parse(r.exercises || '[]'),
      }));
      return JSON.stringify({ sessions });
    },
    {
      name: 'get_recent_sessions',
      description:
        "Returns the user's last N workout sessions (max 10), each with date, duration, program name, and per-exercise reps/feedback. Use for progress questions.",
      schema: z.object({
        limit: z.number().int().min(1).max(10).describe('How many recent sessions, max 10.'),
      }),
    },
  );

  const get_analytics = tool(
    async () => {
      const rows = db
        .prepare('SELECT date, exercises FROM workout_sessions WHERE user_id = ? ORDER BY date ASC')
        .all(userId) as Array<{ date: string; exercises: string }>;
      const sessions = rows.map((r) => ({
        date: r.date,
        exercises: JSON.parse(r.exercises || '[]') as Array<{ name: string; reps: number }>,
      }));

      // Streak
      const sessionDays = [...new Set(sessions.map((s) => s.date.slice(0, 10)))].sort();
      let streak = 0;
      const t = today();
      const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      if (sessionDays.length > 0) {
        let check = sessionDays.includes(t) ? t : sessionDays.includes(yesterday) ? yesterday : null;
        if (check) {
          streak = 1;
          let prev = new Date(check);
          while (true) {
            prev.setDate(prev.getDate() - 1);
            const prevStr = prev.toISOString().slice(0, 10);
            if (sessionDays.includes(prevStr)) streak++;
            else break;
          }
        }
      }

      // Personal bests
      const personalBests: Record<string, number> = {};
      for (const s of sessions) {
        for (const e of s.exercises) {
          if (!personalBests[e.name] || e.reps > personalBests[e.name]) {
            personalBests[e.name] = e.reps;
          }
        }
      }

      // Weekly muscle groups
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
          for (const m of MUSCLE_GROUPS[e.name] ?? []) {
            weeklyMuscleGroups[m] = (weeklyMuscleGroups[m] ?? 0) + e.reps;
          }
        }
      }

      return JSON.stringify({
        totalSessions: sessions.length,
        currentStreak: streak,
        personalBests,
        weeklyMuscleGroups,
      });
    },
    {
      name: 'get_analytics',
      description:
        "Returns aggregate stats: total sessions, current streak (days), personal bests per exercise, and reps-per-muscle-group this week.",
      schema: z.object({}),
    },
  );

  const get_exercise_history = tool(
    async ({ exerciseName }: { exerciseName: string }) => {
      const rows = db
        .prepare('SELECT date, exercises FROM workout_sessions WHERE user_id = ? ORDER BY date ASC')
        .all(userId) as Array<{ date: string; exercises: string }>;

      const sessions: Array<{ date: string; reps: number; setNumber: number }> = [];
      let totalReps = 0;
      let totalSets = 0;
      let personalBest = 0;

      for (const row of rows) {
        const exs = JSON.parse(row.exercises || '[]') as Array<{ name: string; reps: number; setNumber?: number }>;
        for (const ex of exs) {
          if (ex.name === exerciseName) {
            sessions.push({ date: row.date.slice(0, 10), reps: ex.reps, setNumber: ex.setNumber ?? 1 });
            totalReps += ex.reps;
            totalSets += 1;
            if (ex.reps > personalBest) personalBest = ex.reps;
          }
        }
      }

      return JSON.stringify({
        exerciseName,
        totalReps,
        totalSets,
        personalBest,
        sessionCount: new Set(sessions.map((s) => s.date)).size,
        recentSessions: sessions.slice(-10),
      });
    },
    {
      name: 'get_exercise_history',
      description:
        'Returns the complete all-time history for ONE specific exercise: total reps ever, total sets, personal best, and the last 10 sessions where it was performed. Use when the user asks about their history or progress with a specific exercise.',
      schema: z.object({
        exerciseName: z.string().describe('Exact exercise name, e.g. "PushUp", "Squat".'),
      }),
    },
  );

  const get_weight_trend = tool(
    async () => {
      const rows = db
        .prepare(
          'SELECT date, weight_kg FROM body_weight_logs WHERE user_id = ? ORDER BY date ASC',
        )
        .all(userId);
      return JSON.stringify({ logs: rows });
    },
    {
      name: 'get_weight_trend',
      description: "Returns the user's body weight log entries in chronological order.",
      schema: z.object({}),
    },
  );

  const get_today_checkin = tool(
    async () => {
      const row = db
        .prepare('SELECT * FROM daily_checkins WHERE user_id = ? AND date = ?')
        .get(userId, today()) as Record<string, unknown> | undefined;
      if (!row) return JSON.stringify({ exists: false });
      return JSON.stringify({
        exists: true,
        date: row.date,
        sleepQuality: row.sleep_quality,
        energyLevel: row.energy_level,
        soreness: row.soreness_level,
        notes: row.notes ?? null,
      });
    },
    {
      name: 'get_today_checkin',
      description:
        "Returns today's daily check-in (sleep, energy, soreness, notes), or { exists: false } if the user hasn't checked in yet.",
      schema: z.object({}),
    },
  );

  // ─── WRITE TOOLS ────────────────────────────────────────────────────────────

  const log_meal = tool(
    async ({
      mealDescription,
      date,
      calories,
      proteinG,
      carbsG,
      fatG,
    }: {
      mealDescription: string;
      date?: string;
      calories?: number;
      proteinG?: number;
      carbsG?: number;
      fatG?: number;
    }) => {
      let cal: number | null = calories ?? null;
      let pro: number | null = proteinG ?? null;
      let carb: number | null = carbsG ?? null;
      let fat: number | null = fatG ?? null;

      if (cal == null) {
        try {
          const ai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
          const resp = await ai.chat.completions.create({
            model: 'gpt-5-nano',
            messages: [
              {
                role: 'system',
                content:
                  'You are a nutrition expert. Estimate macros for a meal description. Return ONLY valid JSON with keys: calories, protein_g, carbs_g, fat_g (all numbers).',
              },
              { role: 'user', content: `Meal: ${mealDescription}` },
            ],
            response_format: { type: 'json_object' },
          });
          const parsed = JSON.parse(resp.choices[0]?.message?.content || '{}');
          cal = parsed.calories ?? null;
          pro = parsed.protein_g ?? null;
          carb = parsed.carbs_g ?? null;
          fat = parsed.fat_g ?? null;
        } catch {
          /* log without macros */
        }
      }

      const day = date || today();
      const result = db
        .prepare(
          `INSERT INTO nutrition_logs (user_id, date, meal_description, calories, protein_g, carbs_g, fat_g)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(userId, day, mealDescription, cal, pro, carb, fat);

      return JSON.stringify({
        success: true,
        id: result.lastInsertRowid,
        date: day,
        meal: mealDescription,
        calories: cal,
        protein_g: pro,
        carbs_g: carb,
        fat_g: fat,
      });
    },
    {
      name: 'log_meal',
      description:
        "Logs a meal to the user's nutrition diary. If you omit macros, they'll be auto-estimated from the description. Use this whenever the user says they ate something.",
      schema: z.object({
        mealDescription: z.string().describe('What they ate, in plain English.'),
        date: z
          .string()
          .optional()
          .describe('YYYY-MM-DD. Defaults to today.'),
        calories: z.number().optional(),
        proteinG: z.number().optional(),
        carbsG: z.number().optional(),
        fatG: z.number().optional(),
      }),
    },
  );

  const delete_meal = tool(
    async ({ id }: { id: number }) => {
      const r = db
        .prepare('DELETE FROM nutrition_logs WHERE id = ? AND user_id = ?')
        .run(id, userId);
      return JSON.stringify({ success: r.changes > 0, deleted: r.changes });
    },
    {
      name: 'delete_meal',
      description:
        'Deletes a meal entry by its id. Use the id from get_nutrition_today. Only the user can delete their own meals (safety check is automatic).',
      schema: z.object({
        id: z.number().int().describe('The meal row id from get_nutrition_today.'),
      }),
    },
  );

  const log_weight = tool(
    async ({ weightKg, date }: { weightKg: number; date?: string }) => {
      const day = date || today();
      db.prepare(
        `INSERT INTO body_weight_logs (user_id, date, weight_kg)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id, date) DO UPDATE SET weight_kg = excluded.weight_kg`,
      ).run(userId, day, weightKg);
      return JSON.stringify({ success: true, date: day, weight_kg: weightKg });
    },
    {
      name: 'log_weight',
      description:
        "Logs (or overwrites) the user's body weight for a given date. Use whenever they report a new weight.",
      schema: z.object({
        weightKg: z.number().positive().describe('Body weight in kilograms.'),
        date: z.string().optional().describe('YYYY-MM-DD. Defaults to today.'),
      }),
    },
  );

  const save_checkin = tool(
    async ({
      sleepQuality,
      energyLevel,
      soreness,
      notes,
    }: {
      sleepQuality: number;
      energyLevel: number;
      soreness: number;
      notes?: string;
    }) => {
      const day = today();
      db.prepare(
        `INSERT INTO daily_checkins (user_id, date, sleep_quality, energy_level, soreness_level, notes)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, date) DO UPDATE SET
           sleep_quality  = excluded.sleep_quality,
           energy_level   = excluded.energy_level,
           soreness_level = excluded.soreness_level,
           notes          = excluded.notes`,
      ).run(userId, day, sleepQuality, energyLevel, soreness, notes ?? null);
      return JSON.stringify({ success: true, date: day });
    },
    {
      name: 'save_checkin',
      description:
        "Saves today's daily check-in (sleep, energy, soreness ratings on a 1-5 scale, plus optional notes).",
      schema: z.object({
        sleepQuality: z.number().int().min(1).max(5),
        energyLevel: z.number().int().min(1).max(5),
        soreness: z.number().int().min(1).max(5),
        notes: z.string().optional(),
      }),
    },
  );

  const update_profile = tool(
    async (patch: {
      age?: string;
      height?: string;
      weight?: string;
      fitnessLevel?: string;
      medicalIssues?: string;
      availableEquipment?: string;
      timeCommitment?: string;
      goals?: string;
      trainingDays?: string;
    }) => {
      const current = loadProfile(userId);
      const merged = { ...current, ...patch };

      db.prepare(
        `UPDATE profiles SET
           age = ?,
           height = ?,
           weight = ?,
           fitness_level = ?,
           medical_issues = ?,
           available_equipment = ?,
           time_commitment = ?,
           goals = ?,
           training_days = ?,
           updated_at = datetime('now')
         WHERE user_id = ?`,
      ).run(
        merged.age || null,
        merged.height || null,
        merged.weight || null,
        merged.fitnessLevel || 'Beginner',
        merged.medicalIssues || null,
        merged.availableEquipment || 'Bodyweight only',
        merged.timeCommitment || null,
        merged.goals || '',
        merged.trainingDays || null,
        userId,
      );

      // Recalculate nutrition targets in background (matches profile.ts behavior)
      calculateNutritionTargets(merged as UserProfile)
        .then((targets) => {
          if (!targets) return;
          db.prepare(
            `UPDATE profiles SET daily_calories = ?, daily_protein_g = ?, daily_carbs_g = ?, daily_fat_g = ?
             WHERE user_id = ?`,
          ).run(targets.calories, targets.proteinG, targets.carbsG, targets.fatG, userId);
        })
        .catch((err) => console.error('[Agent] nutrition recalc failed:', err.message));

      return JSON.stringify({
        success: true,
        updatedFields: Object.keys(patch),
        note: 'Nutrition targets are being recalculated in the background.',
      });
    },
    {
      name: 'update_profile',
      description:
        "Partially updates the user's profile. Pass only the fields that changed. Triggers an automatic nutrition target recalculation.",
      schema: z.object({
        age: z.string().optional(),
        height: z.string().optional(),
        weight: z.string().optional(),
        fitnessLevel: z.string().optional(),
        medicalIssues: z.string().optional(),
        availableEquipment: z.string().optional(),
        timeCommitment: z.string().optional(),
        goals: z.string().optional(),
        trainingDays: z.string().optional(),
      }),
    },
  );

  // ─── PROGRAM TOOLS ──────────────────────────────────────────────────────────

  const save_workout_program = tool(
    async ({
      workoutName,
      warmup,
      exercises,
    }: {
      workoutName: string;
      warmup: string[];
      exercises: z.infer<typeof programExerciseSchema>[];
    }) => {
      savedProgram = { workoutName, warmup, exercises };
      // Route-level handler persists savedProgram to profiles.current_program and recalculates nutrition.
      return JSON.stringify({
        success: true,
        message: "Program saved. It will be used in the user's next workout session.",
        workoutName,
      });
    },
    {
      name: 'save_workout_program',
      description:
        "Saves a new workout program. Exercise names MUST be in the 7-exercise enum (Squat, PushUp, ShoulderPress, Lunge, BicepCurl, LateralRaise, TricepDip) because those are the only ones the camera can track. Warmup items can be any free-text exercise.",
      schema: z.object({
        workoutName: z.string(),
        warmup: z.array(z.string()),
        exercises: z.array(programExerciseSchema),
      }),
    },
  );

  const auto_regulate_program = tool(
    async () => {
      const p = loadProfile(userId);
      if (!p.currentProgram) {
        return JSON.stringify({ ok: false, reason: 'No active program to regulate.' });
      }
      const rows = db
        .prepare(
          'SELECT id, date, total_duration_seconds, program_name, exercises FROM workout_sessions WHERE user_id = ? ORDER BY date DESC LIMIT 3',
        )
        .all(userId) as Array<{
        id: string;
        date: string;
        total_duration_seconds: number;
        program_name: string | null;
        exercises: string;
      }>;
      const recent: WorkoutSession[] = rows.map((r) => ({
        id: r.id,
        userId: p.userId,
        date: r.date,
        totalDurationSeconds: r.total_duration_seconds,
        programName: r.program_name ?? undefined,
        exercises: JSON.parse(r.exercises || '[]'),
      }));
      const { program: adjusted, adjustments } = autoRegulate(p.currentProgram, recent);
      if (adjustments.length > 0) {
        db.prepare(
          `UPDATE profiles SET current_program = ?, updated_at = datetime('now') WHERE user_id = ?`,
        ).run(JSON.stringify(adjusted), userId);
      }
      return JSON.stringify({
        ok: true,
        adjustments,
        message:
          adjustments.length > 0
            ? `Applied ${adjustments.length} adjustment(s) to the active program.`
            : 'No adjustments needed yet — keep training.',
      });
    },
    {
      name: 'auto_regulate_program',
      description:
        "Runs the auto-regulation algorithm on the user's active program using their last 3 sessions: +1 rep if they hit 100% in 2+ sessions, -1 rep if their average completion is under 75%. Persists changes.",
      schema: z.object({}),
    },
  );

  return {
    tools: [
      get_user_profile,
      get_nutrition_today,
      get_nutrition_history,
      get_recent_sessions,
      get_analytics,
      get_exercise_history,
      get_weight_trend,
      get_today_checkin,
      log_meal,
      delete_meal,
      log_weight,
      save_checkin,
      update_profile,
      save_workout_program,
      auto_regulate_program,
    ],
    getSavedProgram: () => savedProgram,
  };
}
