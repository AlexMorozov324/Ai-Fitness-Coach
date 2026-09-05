import OpenAI from 'openai';
import fs from 'fs';
import path from 'path';
import { UserProfile, WorkoutSession, WorkoutProgram } from '../types';
import { ProgramAdjustment } from './autoRegulate';
import { TRACKABLE_EXERCISES } from './exercises';
import { getDb } from '../db/client';
import { getAiNotes, setAiNotes } from '../util';

const MODEL = 'gpt-5-nano';

let cachedClient: OpenAI | null = null;

/** The shared OpenAI client. Lazy so the process can boot without a key set. */
export function getOpenAI(): OpenAI {
  if (!cachedClient) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error('OPENAI_API_KEY is not set in environment variables');
    cachedClient = new OpenAI({ apiKey });
  }
  return cachedClient;
}

function loadPrompt(name: string): string {
  return fs.readFileSync(path.resolve(__dirname, '../prompts', name), 'utf-8');
}

// ─── generateProgram ─────────────────────────────────────────────────────────

export async function generateProgram(
  profile: UserProfile,
  recentSessions: WorkoutSession[],
): Promise<WorkoutProgram> {
  const ai = getOpenAI();
  const systemInstruction = loadPrompt('expert_prompt.txt');

  const historyText = recentSessions
    .slice(0, 5)
    .map((s, i) => {
      const date = new Date(s.date).toLocaleDateString();
      const exercises = s.exercises?.length
        ? s.exercises.map((e) => `  - ${e.name}: ${e.reps} reps`).join('\n')
        : '  - (No exercises recorded)';
      return `Session ${i + 1} (${date}):\n${exercises}`;
    })
    .join('\n\n');

  // Only state what is actually known. Defaulting an unset field to
  // "Beginner" or "Bodyweight only" tells the model something false and it
  // programs accordingly — better to leave the line out and let it ask.
  const profileLines = [
    profile.age ? `Age: ${profile.age}` : null,
    profile.height ? `Height: ${profile.height}` : null,
    profile.weight ? `Weight: ${profile.weight}` : null,
    profile.fitnessLevel ? `Fitness Level: ${profile.fitnessLevel}` : null,
    profile.availableEquipment ? `Available Equipment: ${profile.availableEquipment}` : null,
    profile.timeCommitment ? `Time Commitment: ${profile.timeCommitment}` : null,
    profile.goals ? `Goals: ${profile.goals}` : null,
    profile.medicalIssues ? `Medical Issues: ${profile.medicalIssues}` : 'Medical Issues: None reported',
  ].filter(Boolean).join('\n');

  const context = `
USER INTAKE PROFILE:
${profileLines}

WORKOUT HISTORY (most recent first):
Total Past Sessions: ${recentSessions.length}
${historyText || 'No sessions recorded yet.'}
  `.trim();

  const response = await ai.chat.completions.create({
    model: MODEL,
    messages: [
      { role: 'system', content: systemInstruction },
      { role: 'user', content: context },
    ],
    response_format: { type: 'json_object' },
  });

  const text = response.choices[0]?.message?.content || '{}';
  let parsed: WorkoutProgram;
  try {
    parsed = JSON.parse(text) as WorkoutProgram;
  } catch {
    throw new Error('AI returned an invalid program (malformed JSON). Please try again.');
  }

  // Validate the model output before it reaches the camera pipeline: every main
  // exercise must map to a pose analyzer, and sets/reps must be sane numbers.
  if (!Array.isArray(parsed.exercises) || parsed.exercises.length === 0) {
    throw new Error('AI returned a program with no exercises. Please try again.');
  }
  const validExercises = parsed.exercises.filter(
    (e) =>
      e && TRACKABLE_EXERCISES.has(e.name) &&
      Number.isFinite(e.sets) && e.sets >= 1 && e.sets <= 10 &&
      Number.isFinite(e.reps) && e.reps >= 1 && e.reps <= 100,
  );
  if (validExercises.length === 0) {
    throw new Error('AI returned a program with no camera-trackable exercises. Please try again.');
  }

  return {
    workoutName: typeof parsed.workoutName === 'string' && parsed.workoutName.trim()
      ? parsed.workoutName
      : 'Custom Workout',
    warmup: Array.isArray(parsed.warmup) ? parsed.warmup.filter((w) => typeof w === 'string') : [],
    exercises: validExercises.map((e) => ({
      name: e.name,
      sets: Math.round(e.sets),
      reps: Math.round(e.reps),
      restSeconds: Number.isFinite(e.restSeconds) && e.restSeconds >= 0 ? Math.round(e.restSeconds) : 60,
      coachNotes: typeof e.coachNotes === 'string' ? e.coachNotes : '',
    })),
  };
}

// ─── generateDebrief ──────────────────────────────────────────────────────────

export interface DebriefContext {
  /** Sessions before today's, newest first — enough to describe a trend, not one noisy point. */
  previousSessions: WorkoutSession[];
  checkin: { sleepQuality: number; energyLevel: number; soreness: number; notes?: string } | null;
  adjustments: ProgramAdjustment[];
  /** The client's stated goal, so progress is framed against what they actually want. */
  goal?: string;
  /** Consecutive training days including today. */
  currentStreak?: number;
  /** Exercises where today beat their previous all-time best set. */
  personalBests?: Array<{ exercise: string; reps: number; previousBest: number }>;
}

const fmtSession = (session: WorkoutSession) =>
  session.exercises.length
    ? session.exercises
        .map((e) => `  - ${e.name} Set ${e.setNumber ?? ''}: ${e.reps}${e.targetReps ? `/${e.targetReps}` : ''} reps${e.feedback.length ? ` [${e.feedback.join(', ')}]` : ''}`)
        .join('\n')
    : '  - (no exercises logged)';

export async function generateDebrief(
  currentSession: WorkoutSession,
  context: DebriefContext,
): Promise<string> {
  const ai = getOpenAI();
  const { previousSessions, checkin, adjustments, goal, currentStreak, personalBests } = context;

  const facts = [
    goal ? `Client's goal: ${goal}.` : null,
    checkin
      ? `Pre-session check-in: Sleep ${checkin.sleepQuality}/5, Energy ${checkin.energyLevel}/5, Soreness ${checkin.soreness}/5${checkin.notes ? `, Notes: "${checkin.notes}"` : ''}.`
      : 'No pre-session check-in recorded.',
    currentStreak && currentStreak > 1 ? `Training streak: ${currentStreak} days in a row.` : null,
    personalBests?.length
      ? 'NEW PERSONAL BESTS today:\n' +
        personalBests.map((pb) => `  - ${pb.exercise}: ${pb.reps} reps (previous best ${pb.previousBest})`).join('\n')
      : null,
    adjustments.length
      ? 'Program adjustments for next session:\n' +
        adjustments.map((a) => `  - ${a.exerciseName}: ${a.oldReps} → ${a.newReps} reps (${a.reason})`).join('\n')
      : 'No program adjustments needed.',
  ].filter(Boolean).join('\n\n');

  const history = previousSessions.length
    ? previousSessions
        .map((s, i) => `PREVIOUS SESSION ${i + 1} (${new Date(s.date).toLocaleDateString()}):\n${fmtSession(s)}`)
        .join('\n\n')
    : 'No previous sessions — this is their first.';

  const userContent = `${facts}

TODAY'S SESSION (${new Date(currentSession.date).toLocaleDateString()}):
${fmtSession(currentSession)}
Total duration: ${Math.round(currentSession.totalDurationSeconds / 60)} min

${history}`;

  const response = await ai.chat.completions.create({
    model: MODEL,
    messages: [
      { role: 'system', content: loadPrompt('debrief_prompt.txt') },
      { role: 'user', content: userContent },
    ],
  });

  return (response.choices[0]?.message?.content || 'Session logged — see you next time.').trim();
}

// ─── generateMealPlan ─────────────────────────────────────────────────────────

export async function generateMealPlan(profile: UserProfile): Promise<{
  meals: Array<{ label: string; description: string; calories: number; proteinG: number; carbsG: number; fatG: number }>;
  totalCalories: number;
  totalProteinG: number;
  totalCarbsG: number;
  totalFatG: number;
} | null> {
  const ai = getOpenAI();

  const p = profile as UserProfile & { dailyCalories?: number; dailyProteinG?: number; dailyCarbsG?: number; dailyFatG?: number; aiNotes?: string };
  if (!p.dailyCalories) return null;

  const response = await ai.chat.completions.create({
    model: MODEL,
    messages: [
      {
        role: 'system',
        content: `You are a sports nutritionist creating a full-day meal plan. Return ONLY valid JSON matching this structure exactly:
{
  "meals": [
    { "label": "Breakfast", "description": "...", "calories": 500, "proteinG": 30, "carbsG": 60, "fatG": 15 },
    { "label": "Lunch", "description": "...", "calories": 700, "proteinG": 45, "carbsG": 80, "fatG": 20 },
    { "label": "Snack", "description": "...", "calories": 250, "proteinG": 15, "carbsG": 25, "fatG": 8 },
    { "label": "Dinner", "description": "...", "calories": 650, "proteinG": 50, "carbsG": 60, "fatG": 18 }
  ]
}
Make the meals hit the daily targets closely. Be specific and realistic — name actual foods and quantities. No markdown.`,
      },
      {
        role: 'user',
        content: `Goals: ${profile.goals || 'general fitness'}
Daily targets: ${p.dailyCalories} kcal | ${p.dailyProteinG}g protein | ${p.dailyCarbsG}g carbs | ${p.dailyFatG}g fat
Food preferences/restrictions from coach notes: ${p.aiNotes || 'none mentioned'}
Fitness level: ${profile.fitnessLevel || 'intermediate'}
Create today's meal plan.`,
      },
    ],
    response_format: { type: 'json_object' },
  });

  const parsed = JSON.parse(response.choices[0]?.message?.content || '{}');
  if (!parsed.meals?.length) return null;

  const totalCalories = parsed.meals.reduce((s: number, m: { calories: number }) => s + m.calories, 0);
  const totalProteinG = parsed.meals.reduce((s: number, m: { proteinG: number }) => s + m.proteinG, 0);
  const totalCarbsG   = parsed.meals.reduce((s: number, m: { carbsG: number }) => s + m.carbsG, 0);
  const totalFatG     = parsed.meals.reduce((s: number, m: { fatG: number }) => s + m.fatG, 0);

  return { meals: parsed.meals, totalCalories, totalProteinG, totalCarbsG, totalFatG };
}

// ─── estimateMealMacros ───────────────────────────────────────────────────────

export interface MealMacros {
  calories: number | null;
  proteinG: number | null;
  carbsG: number | null;
  fatG: number | null;
}

const NO_MACROS: MealMacros = { calories: null, proteinG: null, carbsG: null, fatG: null };

/**
 * Estimates macros for a free-text meal description. Never throws — a meal is
 * still worth logging without macros, so a failed estimate returns all nulls.
 */
export async function estimateMealMacros(mealDescription: string): Promise<MealMacros> {
  try {
    const response = await getOpenAI().chat.completions.create({
      model: MODEL,
      messages: [
        {
          role: 'system',
          content:
            'You are a nutrition expert. Estimate the macros for a meal description. Return ONLY valid JSON with keys: calories, protein_g, carbs_g, fat_g (all numbers). No markdown, no explanation.',
        },
        { role: 'user', content: `Meal: ${mealDescription}` },
      ],
      response_format: { type: 'json_object' },
    });
    const parsed = JSON.parse(response.choices[0]?.message?.content || '{}');
    return {
      calories: parsed.calories ?? null,
      proteinG: parsed.protein_g ?? null,
      carbsG: parsed.carbs_g ?? null,
      fatG: parsed.fat_g ?? null,
    };
  } catch {
    return NO_MACROS;
  }
}

// ─── calculateNutritionTargets ────────────────────────────────────────────────

export async function calculateNutritionTargets(
  profile: UserProfile,
): Promise<{ calories: number; proteinG: number; carbsG: number; fatG: number } | null> {
  // Don't call if we don't have enough data to be useful
  if (!profile.age && !profile.weight) return null;

  const ai = getOpenAI();

  const profileContext = [
    profile.age ? `Age: ${profile.age}` : null,
    profile.height ? `Height: ${profile.height}` : null,
    profile.weight ? `Current weight: ${profile.weight}` : null,
    profile.fitnessLevel ? `Fitness level: ${profile.fitnessLevel}` : null,
    profile.goals ? `Goals: ${profile.goals}` : null,
    profile.availableEquipment ? `Equipment: ${profile.availableEquipment}` : null,
    profile.timeCommitment ? `Training frequency/time: ${profile.timeCommitment}` : null,
    profile.currentProgram
      ? `Current workout program: ${profile.currentProgram.workoutName} — ${profile.currentProgram.exercises.length} exercises, ${profile.currentProgram.exercises.map((e) => `${e.name} ${e.sets}×${e.reps}`).join(', ')}`
      : null,
  ].filter(Boolean).join('\n');

  const response = await ai.chat.completions.create({
    model: MODEL,
    messages: [
      {
        role: 'system',
        content: `You are a sports nutritionist. Calculate personalized daily macro targets for a gym client.
Use their age, height, weight, training intensity and goals to estimate BMR (Harris-Benedict or Mifflin-St Jeor), apply an activity multiplier, then set macros appropriate for their goal (muscle gain, fat loss, maintenance, etc).
If sex is unknown, use an average between male/female formulas.
Return ONLY valid JSON with keys: calories (number), proteinG (number), carbsG (number), fatG (number). No markdown, no explanation.`,
      },
      { role: 'user', content: profileContext },
    ],
    response_format: { type: 'json_object' },
  });

  const parsed = JSON.parse(response.choices[0]?.message?.content || '{}');
  const { calories, proteinG, carbsG, fatG } = parsed;
  if (!calories || !proteinG || !carbsG || !fatG) return null;
  return {
    calories: Math.round(calories),
    proteinG: Math.round(proteinG),
    carbsG: Math.round(carbsG),
    fatG: Math.round(fatG),
  };
}

/**
 * Recalculates and stores a user's daily macro targets in the background.
 * Fire-and-forget by design: callers respond to the client immediately and the
 * targets land a few seconds later. Failures are logged, never thrown.
 */
export function recalcNutritionTargets(userId: number, profile: UserProfile, source: string): void {
  calculateNutritionTargets(profile)
    .then((targets) => {
      if (!targets) return;
      getDb()
        .prepare(
          `UPDATE profiles SET daily_calories = ?, daily_protein_g = ?, daily_carbs_g = ?, daily_fat_g = ?
           WHERE user_id = ?`,
        )
        .run(targets.calories, targets.proteinG, targets.carbsG, targets.fatG, userId);
    })
    .catch((err: Error) => console.error(`[${source}] Nutrition target calc failed:`, err.message));
}

// ─── extractFacts ─────────────────────────────────────────────────────────────

/** Cap on the stored note — it is prepended to every conversation. */
const MAX_COACH_NOTE_CHARS = 400;

export async function extractFacts(
  userMessage: string,
  aiReply: string,
  currentNotes: string,
): Promise<string> {
  const ai = getOpenAI();

  const response = await ai.chat.completions.create({
    model: MODEL,
    messages: [
      {
        role: 'system',
        content: `You maintain a short profile note about a gym client, so their coach remembers them between conversations.

RECORD ONLY DURABLE FACTS ABOUT THE CLIENT — things that would still be true next week:
injuries and pain, physical limitations, dietary preferences and restrictions, equipment and
training location, schedule constraints, stated goals, and relevant health details.

NEVER RECORD:
- the coach's own advice, suggestions, plans or programming ("pause overhead work", "add scapular work")
- questions the coach asked, or anything awaiting the client's answer
- one-off events, small talk, or how the client felt in a single session
- anything already implied by the existing notes

Rules:
- Merge new facts into the existing notes. Do not repeat what is already there.
- Drop facts that the conversation shows are no longer true.
- Terse noun phrases, not sentences. Under 400 characters TOTAL.
- If there is nothing new and durable, return the existing notes EXACTLY as given.
- Return ONLY the notes as plain text. No labels, no markdown, no explanation.`,
      },
      {
        role: 'user',
        content: `CURRENT COACH NOTES:\n${currentNotes || '(empty)'}

NEW CONVERSATION TURN:
User: "${userMessage}"
Coach: "${aiReply}"

Extract any NEW facts worth remembering: injuries, pain, dietary preferences, goals, equipment, sleep patterns, or health-relevant details. Return updated notes.`,
      },
    ],
  });

  // Hard cap: the instruction alone is not a guarantee, and this text is
  // prepended to every conversation the coach has.
  return (response.choices[0]?.message?.content || currentNotes).trim().slice(0, MAX_COACH_NOTE_CHARS);
}

/**
 * Updates the coach's durable notes about a client after a conversation turn.
 *
 * This is what stops the coach forgetting an injury the moment it scrolls out
 * of the 12-turn window (or the moment the user clears the chat). Facts live in
 * profiles.ai_notes, outside the transcript; the agent reads them back at the
 * start of every conversation.
 *
 * Fire-and-forget: the reply is already on its way to the user, and a failed
 * extraction must never break a chat turn.
 *
 * ponytail: last-write-wins. Two messages answered within a second of each
 * other could interleave the read-modify-write and drop one fact. Serialise per
 * user if that ever shows up in practice.
 */
export function updateCoachNotes(userId: number, userMessage: string, reply: string): void {
  const current = getAiNotes(userId);
  extractFacts(userMessage, reply, current)
    .then((updated) => {
      if (updated && updated !== current) setAiNotes(userId, updated);
    })
    .catch((err: Error) => console.error('[Coach notes] update failed:', err.message));
}
