import { describe, it, expect, beforeEach } from 'vitest';
import type Database from 'better-sqlite3';
import { buildTools } from './agentTools';
import { EXERCISE_ENUM } from './exercises';
import { freshTestDb, seedUser, seedSession } from '../test/helpers/testDb';

// These tests call the LangChain tool objects directly — the same objects the
// LangGraph ReAct agent calls at runtime — but WITHOUT going through the LLM.
// That means: no network call, no OPENAI_API_KEY needed, fully deterministic,
// runs in-process against an in-memory SQLite DB. What they verify is "if the
// model decides to call this tool with these arguments, does it do the right
// thing to our data" — the part of the agent that must never be wrong,
// because the LLM's job is only to decide WHEN to call it.
//
// Tool inputs that could trigger a live OpenAI call (e.g. log_meal without
// explicit macros) are deliberately avoided here so this file never needs
// network access or an API key.

type ToolBundle = ReturnType<typeof buildTools>;

function byName(tools: ToolBundle['tools']) {
  return Object.fromEntries(tools.map((t) => [t.name, t])) as Record<string, ToolBundle['tools'][number]>;
}

describe('agentTools', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = freshTestDb();
  });

  describe('get_user_profile', () => {
    it('returns the seeded profile fields', async () => {
      const userId = seedUser(db, {
        displayName: 'Alex',
        fitnessLevel: 'Advanced',
        goals: 'Get stronger',
      });
      const { tools } = buildTools(userId);
      const result = JSON.parse(await byName(tools).get_user_profile.invoke({}));

      expect(result.displayName).toBe('Alex');
      expect(result.fitnessLevel).toBe('Advanced');
      expect(result.goals).toBe('Get stronger');
      expect(result.currentProgram).toBeNull();
    });
  });

  describe('log_meal / get_nutrition_today', () => {
    it('logs a meal with explicit macros and reflects it in totals + remaining', async () => {
      const userId = seedUser(db);
      db.prepare(
        'UPDATE profiles SET daily_calories=?, daily_protein_g=?, daily_carbs_g=?, daily_fat_g=? WHERE user_id=?',
      ).run(2200, 160, 220, 70, userId);

      const { tools } = buildTools(userId);
      const t = byName(tools);

      const logResult = JSON.parse(
        await t.log_meal.invoke({
          mealDescription: '3 eggs and toast',
          calories: 400,
          proteinG: 24,
          carbsG: 30,
          fatG: 18,
        }),
      );
      expect(logResult.success).toBe(true);

      const today = JSON.parse(await t.get_nutrition_today.invoke({}));
      expect(today.meals).toHaveLength(1);
      expect(today.totals).toEqual({ calories: 400, protein_g: 24, carbs_g: 30, fat_g: 18 });
      expect(today.remaining).toEqual({ calories: 1800, protein_g: 136, carbs_g: 190, fat_g: 52 });
    });

    it('lets a user delete their own meal', async () => {
      const userId = seedUser(db);
      const { tools } = buildTools(userId);
      const t = byName(tools);

      const logged = JSON.parse(
        await t.log_meal.invoke({ mealDescription: 'Protein shake', calories: 200, proteinG: 30, carbsG: 10, fatG: 3 }),
      );
      const del = JSON.parse(await t.delete_meal.invoke({ id: logged.id }));
      expect(del).toEqual({ success: true, deleted: 1 });

      const today = JSON.parse(await t.get_nutrition_today.invoke({}));
      expect(today.meals).toHaveLength(0);
    });

    it('SECURITY: a user cannot delete another user\'s meal', async () => {
      const userA = seedUser(db, { username: 'alice' });
      const userB = seedUser(db, { username: 'bob' });
      const toolsA = byName(buildTools(userA).tools);
      const toolsB = byName(buildTools(userB).tools);

      const logged = JSON.parse(
        await toolsA.log_meal.invoke({ mealDescription: "Alice's lunch", calories: 500, proteinG: 20, carbsG: 50, fatG: 15 }),
      );

      // Bob tries to delete Alice's meal by guessing/reusing the row id.
      const del = JSON.parse(await toolsB.delete_meal.invoke({ id: logged.id }));
      expect(del).toEqual({ success: false, deleted: 0 });

      // Alice's meal must still be there.
      const aliceToday = JSON.parse(await toolsA.get_nutrition_today.invoke({}));
      expect(aliceToday.meals).toHaveLength(1);
    });
  });

  describe('log_weight / get_weight_trend', () => {
    it('upserts same-day weight instead of creating duplicate rows', async () => {
      const userId = seedUser(db);
      const { tools } = buildTools(userId);
      const t = byName(tools);
      const today = new Date().toISOString().slice(0, 10);

      await t.log_weight.invoke({ weightKg: 80, date: today });
      await t.log_weight.invoke({ weightKg: 81.5, date: today });

      const trend = JSON.parse(await t.get_weight_trend.invoke({}));
      expect(trend.logs).toHaveLength(1);
      expect(trend.logs[0].weight_kg).toBe(81.5);
    });
  });

  describe('save_checkin / get_today_checkin', () => {
    it('upserts today\'s check-in on a second call rather than duplicating', async () => {
      const userId = seedUser(db);
      const { tools } = buildTools(userId);
      const t = byName(tools);

      await t.save_checkin.invoke({ sleepQuality: 3, energyLevel: 3, soreness: 3 });
      await t.save_checkin.invoke({ sleepQuality: 5, energyLevel: 4, soreness: 1, notes: 'Feeling great' });

      const rowCount = (
        db.prepare('SELECT COUNT(*) AS c FROM daily_checkins WHERE user_id = ?').get(userId) as { c: number }
      ).c;
      expect(rowCount).toBe(1);

      const checkin = JSON.parse(await t.get_today_checkin.invoke({}));
      expect(checkin).toMatchObject({ exists: true, sleepQuality: 5, energyLevel: 4, soreness: 1, notes: 'Feeling great' });
    });
  });

  describe('save_workout_program — the anti-hallucination guardrail', () => {
    it('accepts a program using only camera-trackable exercise names', async () => {
      const userId = seedUser(db);
      const { tools, getSavedProgram } = buildTools(userId);
      const t = byName(tools);

      const res = JSON.parse(
        await t.save_workout_program.invoke({
          workoutName: 'Upper Body A',
          warmup: ['Arm circles'],
          exercises: [
            { name: 'PushUp', sets: 3, reps: 12, restSeconds: 60, coachNotes: 'Keep core tight' },
            { name: 'LateralRaise', sets: 3, reps: 15, restSeconds: 45, coachNotes: 'Light weight, control it' },
          ],
        }),
      );

      expect(res.success).toBe(true);
      expect(getSavedProgram()?.exercises.map((e) => e.name)).toEqual(['PushUp', 'LateralRaise']);
    });

    it('rejects an exercise name outside the 7-value enum, even though nothing else about the call is malformed', async () => {
      const userId = seedUser(db);
      const { tools, getSavedProgram } = buildTools(userId);
      const t = byName(tools);

      await expect(
        t.save_workout_program.invoke({
          workoutName: 'Leg Day',
          warmup: [],
          // "Deadlift" has no pose analyzer — the camera cannot track it.
          exercises: [{ name: 'Deadlift', sets: 3, reps: 5, restSeconds: 90, coachNotes: 'Go heavy' }],
        }),
      ).rejects.toThrow();

      // Nothing should have been staged for persistence.
      expect(getSavedProgram()).toBeUndefined();
    });

    it('the enum matches the 7 exercises the frontend can actually track', () => {
      // Kept in sync manually with EXERCISE_ANALYZERS in
      // frontend/src/views/LiveSessionView.tsx — see AI_AGENT_TESTING.md for why
      // this isn't cross-imported automatically (pose.ts pulls in browser-only
      // MediaPipe APIs that don't run under the Node test runner).
      const cameraTrackable = ['Squat', 'PushUp', 'ShoulderPress', 'Lunge', 'BicepCurl', 'LateralRaise', 'TricepDip'];
      expect([...EXERCISE_ENUM].sort()).toEqual([...cameraTrackable].sort());
    });
  });

  describe('auto_regulate_program', () => {
    it('reports ok:false when the user has no active program', async () => {
      const userId = seedUser(db); // no currentProgram set
      const { tools } = buildTools(userId);

      const res = JSON.parse(await byName(tools).auto_regulate_program.invoke({}));
      expect(res).toEqual({ ok: false, reason: 'No active program to regulate.' });
    });

    it('applies and PERSISTS a rep adjustment to the stored profile', async () => {
      const program = {
        workoutName: 'Full Body',
        warmup: [],
        exercises: [{ name: 'Squat', sets: 3, reps: 10, restSeconds: 60, coachNotes: '' }],
      };
      const userId = seedUser(db, { currentProgram: program });
      seedSession(db, userId, { date: '2026-07-20', exercises: [{ name: 'Squat', reps: 10, targetReps: 10 }] });
      seedSession(db, userId, { date: '2026-07-18', exercises: [{ name: 'Squat', reps: 10, targetReps: 10 }] });

      const { tools } = buildTools(userId);
      const res = JSON.parse(await byName(tools).auto_regulate_program.invoke({}));

      expect(res.ok).toBe(true);
      expect(res.adjustments).toHaveLength(1);

      // Confirm it was actually written back to the DB, not just returned.
      const row = db.prepare('SELECT current_program FROM profiles WHERE user_id = ?').get(userId) as {
        current_program: string;
      };
      const persisted = JSON.parse(row.current_program);
      expect(persisted.exercises[0].reps).toBe(11);
    });
  });

  describe('get_analytics', () => {
    it('computes a current streak from consecutive daily sessions', async () => {
      const userId = seedUser(db);
      const today = new Date();
      const yesterday = new Date(Date.now() - 86400000);
      seedSession(db, userId, { date: today.toISOString(), exercises: [{ name: 'Squat', reps: 10 }] });
      seedSession(db, userId, { date: yesterday.toISOString(), exercises: [{ name: 'Squat', reps: 10 }] });

      const { tools } = buildTools(userId);
      const analytics = JSON.parse(await byName(tools).get_analytics.invoke({}));

      expect(analytics.currentStreak).toBe(2);
      expect(analytics.totalSessions).toBe(2);
      expect(analytics.personalBests.Squat).toBe(10);
    });
  });

  describe('tool registry', () => {
    it('exposes exactly 15 uniquely-named tools', () => {
      const userId = seedUser(db);
      const { tools } = buildTools(userId);
      const names = tools.map((t) => t.name);

      expect(names).toHaveLength(15);
      expect(new Set(names).size).toBe(15); // no accidental duplicate registration
    });
  });
});
