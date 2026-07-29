import OpenAI from 'openai';
import fs from 'fs';
import path from 'path';
import { UserProfile, WorkoutSession, WorkoutProgram } from '../types';
import { ProgramAdjustment } from './autoRegulate';
import { getDb } from '../db/client';

const MODEL = 'gpt-5-nano';

let _ai: OpenAI | null = null;

function getAI(): OpenAI {
  if (!_ai) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error('OPENAI_API_KEY is not set in environment variables');
    _ai = new OpenAI({ apiKey });
  }
  return _ai;
}

function loadPrompt(name: string): string {
  return fs.readFileSync(path.resolve(__dirname, '../prompts', name), 'utf-8');
}

// OpenAI function tool for saving a workout program
const SAVE_PROGRAM_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'save_workout_program',
    description:
      'Saves a new custom workout program for the user. Call this ONLY when the user explicitly asks to create, save, or update their workout program for their next session.',
    parameters: {
      type: 'object',
      properties: {
        workoutName: {
          type: 'string',
          description: 'A short, motivating name for the workout session.',
        },
        warmup: {
          type: 'array',
          items: { type: 'string' },
          description: '2–3 warmup exercise names as plain strings.',
        },
        exercises: {
          type: 'array',
          description: 'The main tracked exercises in the workout.',
          items: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
                description: 'MUST be exactly one of: "Squat", "PushUp", "ShoulderPress", "Lunge", "BicepCurl", "LateralRaise", or "TricepDip". No other values are allowed.',
              },
              sets: { type: 'number', description: 'Number of sets.' },
              reps: { type: 'number', description: 'Target reps per set.' },
              restSeconds: { type: 'number', description: 'Rest time between sets in seconds.' },
              coachNotes: { type: 'string', description: 'A short coaching tip for this exercise.' },
            },
            required: ['name', 'sets', 'reps', 'restSeconds', 'coachNotes'],
          },
        },
      },
      required: ['workoutName', 'warmup', 'exercises'],
    },
  },
};

const GET_NUTRITION_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'get_nutrition_summary',
    description: "Returns the user's logged meals and macro totals for today, plus their daily targets. Call this when the user asks about their nutrition, calories, protein, or food today.",
    parameters: { type: 'object', properties: {} },
  },
};

const GET_SESSION_HISTORY_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'get_session_history',
    description: "Returns the user's recent workout sessions with exercises and rep counts. Call this when the user asks about past workouts, progress, or training history.",
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Number of sessions to return (default 5, max 10).' },
      },
    },
  },
};

const GET_PERSONAL_BESTS_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'get_personal_bests',
    description: "Returns the user's all-time best rep counts per exercise. Call this when the user asks about their records, PRs, or best performance.",
    parameters: { type: 'object', properties: {} },
  },
};

const GET_WEIGHT_TREND_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'get_body_weight_trend',
    description: "Returns the user's recent body weight log entries. Call this when the user asks about their weight, weight change, or body composition trend.",
    parameters: { type: 'object', properties: {} },
  },
};

const ALL_TOOLS = [
  SAVE_PROGRAM_TOOL,
  GET_NUTRITION_TOOL,
  GET_SESSION_HISTORY_TOOL,
  GET_PERSONAL_BESTS_TOOL,
  GET_WEIGHT_TREND_TOOL,
];

// ─── Tool execution helpers ───────────────────────────────────────────────────

function execNutritionSummary(userId: number): object {
  const db = getDb();
  const today = new Date().toISOString().slice(0, 10);
  const meals = db
    .prepare('SELECT meal_description, calories, protein_g, carbs_g, fat_g FROM nutrition_logs WHERE user_id = ? AND date = ? ORDER BY created_at ASC')
    .all(userId, today) as Array<{ meal_description: string; calories: number; protein_g: number; carbs_g: number; fat_g: number }>;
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
    .prepare('SELECT daily_calories, daily_protein_g, daily_carbs_g, daily_fat_g FROM profiles WHERE user_id = ?')
    .get(userId) as { daily_calories: number | null; daily_protein_g: number | null; daily_carbs_g: number | null; daily_fat_g: number | null } | undefined;
  return {
    date: today,
    meals_logged: meals.length,
    meals: meals.map((m) => m.meal_description),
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
    remaining_calories: targets?.daily_calories
      ? Math.round(targets.daily_calories - totals.calories)
      : null,
  };
}

function execSessionHistory(userId: number, limit = 5): object {
  const db = getDb();
  const cap = Math.min(limit, 10);
  const rows = db
    .prepare('SELECT date, total_duration_seconds, program_name, exercises FROM workout_sessions WHERE user_id = ? ORDER BY date DESC LIMIT ?')
    .all(userId, cap) as Array<{ date: string; total_duration_seconds: number; program_name: string | null; exercises: string }>;
  return rows.map((r) => {
    const exs = JSON.parse(r.exercises || '[]') as Array<{ name: string; reps: number }>;
    const summary = exs.reduce((acc: Record<string, number>, e) => {
      acc[e.name] = (acc[e.name] || 0) + e.reps;
      return acc;
    }, {});
    return {
      date: r.date.slice(0, 10),
      duration_minutes: Math.round(r.total_duration_seconds / 60),
      program: r.program_name || null,
      exercises: summary,
    };
  });
}

function execPersonalBests(userId: number): object {
  const db = getDb();
  const rows = db
    .prepare('SELECT exercises FROM workout_sessions WHERE user_id = ?')
    .all(userId) as Array<{ exercises: string }>;
  const bests: Record<string, number> = {};
  for (const r of rows) {
    const exs = JSON.parse(r.exercises || '[]') as Array<{ name: string; reps: number }>;
    for (const e of exs) {
      if (!bests[e.name] || e.reps > bests[e.name]) bests[e.name] = e.reps;
    }
  }
  return bests;
}

function execWeightTrend(userId: number): object {
  const db = getDb();
  return db
    .prepare('SELECT date, weight_kg FROM body_weight_logs WHERE user_id = ? ORDER BY date DESC LIMIT 10')
    .all(userId) as Array<{ date: string; weight_kg: number }>;
}

// ─── generateProgram ─────────────────────────────────────────────────────────

export async function generateProgram(
  profile: UserProfile,
  recentSessions: WorkoutSession[],
): Promise<WorkoutProgram> {
  const ai = getAI();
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

  const context = `
USER INTAKE PROFILE:
Age: ${profile.age || 'Not specified'}
Weight: ${profile.weight || 'Not specified'}
Fitness Level: ${profile.fitnessLevel || 'Beginner'}
Available Equipment: ${profile.availableEquipment || 'None'}
Time Commitment: ${profile.timeCommitment || 'Not specified'}
Goals: ${profile.goals || 'Not specified'}
Medical Issues: ${profile.medicalIssues || 'None'}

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
  const TRACKABLE = new Set(['Squat', 'PushUp', 'ShoulderPress', 'Lunge', 'BicepCurl', 'LateralRaise', 'TricepDip']);
  if (!Array.isArray(parsed.exercises) || parsed.exercises.length === 0) {
    throw new Error('AI returned a program with no exercises. Please try again.');
  }
  const validExercises = parsed.exercises.filter(
    (e) =>
      e && TRACKABLE.has(e.name) &&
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

// ─── chat ─────────────────────────────────────────────────────────────────────

export async function chat(
  message: string,
  history: Array<{ role: string; text: string }>,
  profile?: UserProfile,
  sessions?: WorkoutSession[],
  opts?: { userId?: number },
): Promise<{ reply: string; sources?: string[]; savedProgram?: WorkoutProgram }> {
  const ai = getAI();
  const systemInstruction = loadPrompt('chat_prompt.txt');

  const historyContext = (sessions || [])
    .slice(0, 5)
    .map((s, i) => {
      const date = new Date(s.date).toLocaleDateString();
      const exercisesList = s.exercises?.length
        ? s.exercises.map((e) => `- ${e.name}: ${e.reps} reps`).join('\n')
        : '- (No exercises recorded)';
      return `#${i + 1} Session on ${date}\n${exercisesList}`;
    })
    .join('\n\n');

  const context = `
CURRENT USER PROFILE:
Name: ${profile?.displayName || 'Unknown'}
Age: ${profile?.age || 'Not specified'}
Weight: ${profile?.weight || 'Not specified'}
Fitness Level: ${profile?.fitnessLevel || 'Beginner'}
Medical Issues & Injuries: ${profile?.medicalIssues || 'None reported'}
Available Equipment: ${profile?.availableEquipment || 'None'}
Goals: ${profile?.goals || 'Not specified'}

COACH NOTES (facts extracted from lifestyle conversations — treat as ground truth):
${(profile as UserProfile & { aiNotes?: string })?.aiNotes || 'No notes yet.'}

CURRENT ACTIVE WORKOUT PROGRAM:
${profile?.currentProgram ? JSON.stringify(profile.currentProgram, null, 2) : 'No active program set.'}

WORKOUT HISTORY (most recent first):
Total Past Sessions: ${(sessions || []).length}
${historyContext || '(No sessions yet)'}

INSTRUCTION:
- Read their profile, coach notes, and workout history carefully.
- If they ask about their "last workout", refer to Session #1.
- ALWAYS check Coach Notes for injuries, pain, or limitations — never suggest exercises that conflict with them.
- You have access to tools to fetch real-time data (nutrition, sessions, personal bests, weight trend) — use them when relevant instead of guessing.
  `.trim();

  const MAX_CHAT_TURNS = 12;
  const recent = history.slice(-MAX_CHAT_TURNS);

  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: 'system', content: systemInstruction },
    { role: 'user', content: context },
    { role: 'assistant', content: 'Understood. I have your full profile and history. How can I help?' },
    ...recent.map((m) => ({
      role: (m.role === 'model' ? 'assistant' : m.role) as 'user' | 'assistant',
      content: m.text,
    })),
    { role: 'user', content: message },
  ];

  const response = await ai.chat.completions.create({
    model: MODEL,
    messages,
    tools: ALL_TOOLS,
    tool_choice: 'auto',
  });

  const choice = response.choices[0];
  const toolCalls = choice?.message?.tool_calls;

  if (!toolCalls?.length) {
    return { reply: choice?.message?.content || "I didn't get a response. Try again.", sources: [] };
  }

  // Execute all tool calls (may be parallel)
  let savedProgram: WorkoutProgram | undefined;
  const toolResultMessages: OpenAI.Chat.Completions.ChatCompletionToolMessageParam[] = [];

  for (const toolCall of toolCalls) {
    let result: unknown;
    const tc = toolCall as OpenAI.Chat.Completions.ChatCompletionMessageToolCall & { function: { name: string; arguments: string } };
    const fn = tc.function.name;
    const args = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};

    if (fn === 'save_workout_program') {
      savedProgram = args as WorkoutProgram;
      result = { success: true, message: "Workout program saved successfully to the user's profile." };
    } else if (fn === 'get_nutrition_summary' && opts?.userId) {
      result = execNutritionSummary(opts.userId);
    } else if (fn === 'get_session_history' && opts?.userId) {
      result = execSessionHistory(opts.userId, args.limit);
    } else if (fn === 'get_personal_bests' && opts?.userId) {
      result = execPersonalBests(opts.userId);
    } else if (fn === 'get_body_weight_trend' && opts?.userId) {
      result = execWeightTrend(opts.userId);
    } else {
      result = { error: 'Tool unavailable' };
    }

    toolResultMessages.push({
      role: 'tool',
      tool_call_id: toolCall.id,
      content: JSON.stringify(result),
    });
  }

  const followUpMessages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    ...messages,
    choice.message,
    ...toolResultMessages,
  ];

  const response2 = await ai.chat.completions.create({
    model: MODEL,
    messages: followUpMessages,
  });

  return {
    reply: response2.choices[0]?.message?.content ||
      'Your request was processed.',
    savedProgram,
    sources: [],
  };
}

// ─── generateDebrief ──────────────────────────────────────────────────────────

export async function generateDebrief(
  currentSession: WorkoutSession,
  previousSession: WorkoutSession | null,
  checkin: { sleepQuality: number; energyLevel: number; soreness: number; notes?: string } | null,
  adjustments: ProgramAdjustment[],
): Promise<string> {
  const ai = getAI();

  const checkinText = checkin
    ? `Pre-session check-in: Sleep ${checkin.sleepQuality}/5, Energy ${checkin.energyLevel}/5, Soreness ${checkin.soreness}/5${checkin.notes ? `, Notes: "${checkin.notes}"` : ''}.`
    : 'No pre-session check-in recorded.';

  const fmtSession = (s: WorkoutSession) =>
    s.exercises.length
      ? s.exercises
          .map((e) => `  - ${e.name} Set ${e.setNumber ?? ''}: ${e.reps}${e.targetReps ? `/${e.targetReps}` : ''} reps${e.feedback.length ? ` [${e.feedback.join(', ')}]` : ''}`)
          .join('\n')
      : '  - (no exercises logged)';

  const adjustText = adjustments.length
    ? 'Program adjustments for next session:\n' +
      adjustments.map((a) => `  - ${a.exerciseName}: ${a.oldReps} → ${a.newReps} reps (${a.reason})`).join('\n')
    : 'No program adjustments needed.';

  const prompt = `You are an AI Personal Trainer writing a short post-session debrief for your client. Be encouraging, specific, and honest.

${checkinText}

TODAY'S SESSION (${new Date(currentSession.date).toLocaleDateString()}):
${fmtSession(currentSession)}
Total duration: ${Math.round(currentSession.totalDurationSeconds / 60)} min

${
  previousSession
    ? `PREVIOUS SESSION (${new Date(previousSession.date).toLocaleDateString()}):
${fmtSession(previousSession)}`
    : 'No previous session to compare.'
}

${adjustText}

Write a 2–3 sentence debrief: acknowledge their effort today, compare to last session if available, and mention any auto-regulation changes. Keep it motivating and personal. Plain text only, no markdown.`;

  const response = await ai.chat.completions.create({
    model: MODEL,
    messages: [{ role: 'user', content: prompt }],
  });

  return (response.choices[0]?.message?.content || 'Great session today! Keep it up.').trim();
}

// ─── generateMealPlan ─────────────────────────────────────────────────────────

export async function generateMealPlan(profile: UserProfile): Promise<{
  meals: Array<{ label: string; description: string; calories: number; proteinG: number; carbsG: number; fatG: number }>;
  totalCalories: number;
  totalProteinG: number;
  totalCarbsG: number;
  totalFatG: number;
} | null> {
  const ai = getAI();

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

// ─── calculateNutritionTargets ────────────────────────────────────────────────

export async function calculateNutritionTargets(
  profile: UserProfile,
): Promise<{ calories: number; proteinG: number; carbsG: number; fatG: number } | null> {
  // Don't call if we don't have enough data to be useful
  if (!profile.age && !profile.weight) return null;

  const ai = getAI();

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

// ─── extractFacts ─────────────────────────────────────────────────────────────

export async function extractFacts(
  userMessage: string,
  aiReply: string,
  currentNotes: string,
): Promise<string> {
  const ai = getAI();

  const response = await ai.chat.completions.create({
    model: MODEL,
    messages: [
      {
        role: 'system',
        content: `You are a fitness profile analyzer. Extract important facts from conversations and maintain a concise coach notes document.
Rules:
- Merge new facts with existing notes — do not repeat what's already there.
- Remove facts that are now outdated.
- Keep the total under 400 characters.
- If there are no new facts, return the current notes UNCHANGED.
- Return ONLY the updated notes as plain text. No labels, no markdown, no explanation.`,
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

  return (response.choices[0]?.message?.content || currentNotes).trim();
}
