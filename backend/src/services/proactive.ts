import cron from 'node-cron';
import TelegramBot from 'node-telegram-bot-api';
import OpenAI from 'openai';
import { getDb } from '../db/client';

type LinkedUser = {
  id: number;
  username: string;
  display_name: string;
  telegram_chat_id: string;
  goals: string;
  fitness_level: string;
  medical_issues: string | null;
  ai_notes: string | null;
  training_days: string | null;
  current_program: string | null;
};

function getAI(): OpenAI {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('OPENAI_API_KEY not set');
  return new OpenAI({ apiKey: key });
}

function getAllLinkedUsers(): LinkedUser[] {
  const db = getDb();
  return db.prepare(`
    SELECT u.id, u.username, u.display_name, u.telegram_chat_id,
           p.goals, p.fitness_level, p.medical_issues, p.ai_notes,
           p.training_days, p.current_program
    FROM users u
    JOIN profiles p ON p.user_id = u.id
    WHERE u.telegram_chat_id IS NOT NULL
  `).all() as LinkedUser[];
}

function wasRecentlySent(userId: number, type: string, withinHours: number): boolean {
  const db = getDb();
  const row = db.prepare(`
    SELECT 1 FROM proactive_log
    WHERE user_id = ? AND type = ?
      AND sent_at > datetime('now', ?)
    LIMIT 1
  `).get(userId, type, `-${withinHours} hours`);
  return !!row;
}

function logSent(userId: number, type: string): void {
  const db = getDb();
  db.prepare('INSERT INTO proactive_log (user_id, type) VALUES (?, ?)').run(userId, type);
}

function trainedToday(userId: number): boolean {
  const db = getDb();
  const today = new Date().toISOString().slice(0, 10);
  const row = db.prepare(`
    SELECT 1 FROM workout_sessions
    WHERE user_id = ? AND date LIKE ?
    LIMIT 1
  `).get(userId, `${today}%`);
  return !!row;
}

function trainedThisWeek(userId: number): boolean {
  const db = getDb();
  // Monday of current week
  const now = new Date();
  const day = now.getDay(); // 0=Sun,1=Mon,...
  const monday = new Date(now);
  monday.setDate(now.getDate() - (day === 0 ? 6 : day - 1));
  const mondayStr = monday.toISOString().slice(0, 10);
  const row = db.prepare(`
    SELECT 1 FROM workout_sessions
    WHERE user_id = ? AND date >= ?
    LIMIT 1
  `).get(userId, mondayStr);
  return !!row;
}

function isTodayTrainingDay(trainingDays: string | null): boolean {
  if (!trainingDays?.trim()) return true;
  const today = new Date().toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase();
  const days = trainingDays.toLowerCase().split(/[\s,]+/);
  return days.some((d) => today.startsWith(d.slice(0, 3)));
}

function hasActiveInjury(aiNotes: string | null): boolean {
  if (!aiNotes) return false;
  const injuryKeywords = ['hurt', 'pain', 'sore', 'ache', 'injury', 'injured', 'tweak', 'strain', 'sprain', 'discomfort', 'tight'];
  const lower = aiNotes.toLowerCase();
  return injuryKeywords.some((k) => lower.includes(k));
}

function trainedYesterday(userId: number): boolean {
  const db = getDb();
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const row = db.prepare('SELECT 1 FROM workout_sessions WHERE user_id = ? AND date LIKE ? LIMIT 1')
    .get(userId, `${yesterday}%`);
  return !!row;
}

function isDeloadDue(programStartDate: string | null): boolean {
  if (!programStartDate) return false;
  const start = new Date(programStartDate);
  const weeksDiff = (Date.now() - start.getTime()) / (1000 * 60 * 60 * 24 * 7);
  return weeksDiff >= 4;
}

function mealsLoggedToday(userId: number): number {
  const db = getDb();
  const today = new Date().toISOString().slice(0, 10);
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM nutrition_logs WHERE user_id = ? AND date = ?')
    .get(userId, today) as { cnt: number };
  return row.cnt;
}

async function generateMessage(systemPrompt: string, userContext: string): Promise<string> {
  const ai = getAI();
  const response = await ai.chat.completions.create({
    model: 'gpt-5-nano',
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContext },
    ],
  });
  return (response.choices[0]?.message?.content || '').trim();
}

// ─── Existing cron handlers ────────────────────────────────────────────────────

async function sendWorkoutReminders(bot: TelegramBot): Promise<void> {
  const users = getAllLinkedUsers();
  for (const user of users) {
    try {
      if (!isTodayTrainingDay(user.training_days)) continue;
      if (trainedToday(user.id)) continue;
      if (wasRecentlySent(user.id, 'workout_reminder', 20)) continue;

      const message = await generateMessage(
        `You are a personal fitness coach sending a proactive workout reminder via Telegram.
Keep it short (2-3 sentences max), conversational, and motivating — like a real coach texting their athlete.
Do NOT use markdown formatting. Do NOT start with "Hey [Name]" every single time — vary your opening.
Sound natural, warm, and slightly urgent without being pushy.`,
        `Client profile:
Name: ${user.display_name}
Goals: ${user.goals || 'general fitness'}
Fitness level: ${user.fitness_level || 'beginner'}
Today's workout program: ${user.current_program ? JSON.parse(user.current_program).workoutName : 'free session'}
Coach notes (context): ${user.ai_notes || 'none'}
Training schedule: ${user.training_days || 'flexible'}

Today is ${new Date().toLocaleDateString('en-US', { weekday: 'long' })} and they haven't logged a workout yet.
Write a short, personalized reminder to get them to train today.`,
      );

      await bot.sendMessage(user.telegram_chat_id, message);
      logSent(user.id, 'workout_reminder');
      console.log(`[Proactive] Workout reminder sent to ${user.username}`);
    } catch (err) {
      console.error(`[Proactive] Failed to send workout reminder to ${user.username}:`, (err as Error).message);
    }
  }
}

async function sendInjuryFollowups(bot: TelegramBot): Promise<void> {
  const users = getAllLinkedUsers();
  for (const user of users) {
    try {
      if (!hasActiveInjury(user.ai_notes)) continue;
      if (wasRecentlySent(user.id, 'injury_followup', 48)) continue;

      const message = await generateMessage(
        `You are a personal fitness coach following up on a client's injury or physical discomfort via Telegram.
Keep it short (2-3 sentences), warm, and genuinely curious — like a real coach checking in.
Do NOT use markdown. Ask a specific question about how they're feeling based on their injury context.
Sound natural, not clinical.`,
        `Client profile:
Name: ${user.display_name}
Goals: ${user.goals || 'general fitness'}
Coach notes containing injury info: ${user.ai_notes}

Write a short, personalized follow-up message checking in on how their injury or discomfort is doing today.
Reference the specific body part or issue mentioned in the notes. Ask if they're ready to train or need more rest.`,
      );

      await bot.sendMessage(user.telegram_chat_id, message);
      logSent(user.id, 'injury_followup');
      console.log(`[Proactive] Injury follow-up sent to ${user.username}`);
    } catch (err) {
      console.error(`[Proactive] Failed to send injury follow-up to ${user.username}:`, (err as Error).message);
    }
  }
}

async function sendMissedWorkoutFollowups(bot: TelegramBot): Promise<void> {
  const users = getAllLinkedUsers();
  for (const user of users) {
    try {
      if (!isTodayTrainingDay(user.training_days)) continue;
      if (trainedYesterday(user.id)) continue;
      if (wasRecentlySent(user.id, 'missed_followup', 20)) continue;

      const message = await generateMessage(
        `You are a personal fitness coach following up with a client who missed their workout yesterday.
Be warm, empathetic, and non-judgmental — like a real coach checking in, not scolding.
Keep it 2 sentences. Ask what happened and offer to reschedule or modify. No markdown.`,
        `Client: ${user.display_name}. Goals: ${user.goals}. Coach notes: ${user.ai_notes || 'none'}.
They missed their scheduled workout yesterday. Send a caring follow-up.`,
      );

      await bot.sendMessage(user.telegram_chat_id, message);
      logSent(user.id, 'missed_followup');
      console.log(`[Proactive] Missed workout follow-up sent to ${user.username}`);
    } catch (err) {
      console.error(`[Proactive] Missed workout follow-up failed for ${user.username}:`, (err as Error).message);
    }
  }
}

async function sendDeloadSuggestions(bot: TelegramBot): Promise<void> {
  const db = getDb();
  const users = getAllLinkedUsers();
  const withDates = db.prepare(`
    SELECT u.id, p.program_start_date FROM users u
    JOIN profiles p ON p.user_id = u.id
    WHERE u.telegram_chat_id IS NOT NULL
  `).all() as Array<{ id: number; program_start_date: string | null }>;
  const dateMap = new Map(withDates.map((r) => [r.id, r.program_start_date]));

  for (const user of users) {
    try {
      const startDate = dateMap.get(user.id) ?? null;
      if (!isDeloadDue(startDate)) continue;
      if (wasRecentlySent(user.id, 'deload_suggestion', 168)) continue;

      const message = await generateMessage(
        `You are a personal fitness coach suggesting a deload week to a client.
Explain briefly what a deload is and why it's important. Keep it 2-3 sentences, encouraging, conversational. No markdown.`,
        `Client: ${user.display_name}. They've been on the same training program for 4+ weeks.
Suggest a deload week — lighter weights, same exercises, focus on recovery.`,
      );

      await bot.sendMessage(user.telegram_chat_id, message);
      logSent(user.id, 'deload_suggestion');
      console.log(`[Proactive] Deload suggestion sent to ${user.username}`);
    } catch (err) {
      console.error(`[Proactive] Deload suggestion failed for ${user.username}:`, (err as Error).message);
    }
  }
}

// ─── New cron handlers ─────────────────────────────────────────────────────────

// Sunday weekly check-in: ask weight + how they feel + offer program review
async function sendWeeklyCheckin(bot: TelegramBot): Promise<void> {
  const users = getAllLinkedUsers();
  for (const user of users) {
    try {
      if (wasRecentlySent(user.id, 'weekly_checkin', 144)) continue; // 6-day buffer

      const message = await generateMessage(
        `You are a personal fitness coach doing a Sunday weekly check-in with your client via Telegram.
In one warm, natural message ask them: (1) what their current weight is, (2) how they've been feeling this week — energy, mood, soreness, stress, (3) whether they'd like you to adjust their workout program for the coming week based on how things are going.
Keep it under 4 sentences. Sound like a real coach texting, not a survey. No markdown.`,
        `Client: ${user.display_name}.
Goals: ${user.goals || 'general fitness'}.
Current program: ${user.current_program ? JSON.parse(user.current_program).workoutName : 'none set'}.
Coach notes: ${user.ai_notes || 'none'}.
It is Sunday — this is the weekly check-in.`,
      );

      await bot.sendMessage(user.telegram_chat_id, message);
      logSent(user.id, 'weekly_checkin');
      console.log(`[Proactive] Weekly check-in sent to ${user.username}`);
    } catch (err) {
      console.error(`[Proactive] Weekly check-in failed for ${user.username}:`, (err as Error).message);
    }
  }
}

// 1st of month: monthly progress summary
async function sendMonthlyProgressReport(bot: TelegramBot): Promise<void> {
  const db = getDb();
  const users = getAllLinkedUsers();
  const monthStart = new Date();
  monthStart.setDate(1);
  // Look at the PREVIOUS month (since we're on the 1st)
  const prevMonthEnd = new Date(monthStart.getTime() - 1);
  const prevMonthStart = new Date(prevMonthEnd);
  prevMonthStart.setDate(1);
  const startStr = prevMonthStart.toISOString().slice(0, 10);
  const endStr = prevMonthEnd.toISOString().slice(0, 10);
  const monthName = prevMonthStart.toLocaleDateString('en-US', { month: 'long' });

  for (const user of users) {
    try {
      if (wasRecentlySent(user.id, 'monthly_progress', 720)) continue; // ~30 days

      const sessionCount = (db.prepare(
        'SELECT COUNT(*) AS cnt FROM workout_sessions WHERE user_id = ? AND date >= ? AND date <= ?'
      ).get(user.id, startStr, endStr) as { cnt: number }).cnt;

      if (sessionCount === 0) continue; // no activity last month — skip, don't demotivate

      const weightLogs = db.prepare(
        'SELECT weight_kg, date FROM body_weight_logs WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date ASC'
      ).all(user.id, startStr, endStr) as Array<{ weight_kg: number; date: string }>;

      const weightChangeLine = weightLogs.length >= 2
        ? `Weight change: ${(weightLogs[weightLogs.length - 1].weight_kg - weightLogs[0].weight_kg) > 0 ? '+' : ''}${(weightLogs[weightLogs.length - 1].weight_kg - weightLogs[0].weight_kg).toFixed(1)} kg.`
        : 'Weight not tracked this month.';

      const message = await generateMessage(
        `You are a personal fitness coach sending a monthly progress summary for the previous month via Telegram.
Be warm, specific, and genuinely encouraging. Highlight their consistency and any progress. Keep it 3-4 sentences. No markdown.`,
        `Client: ${user.display_name}.
Month: ${monthName}.
Sessions completed: ${sessionCount}.
${weightChangeLine}
Goals: ${user.goals || 'general fitness'}.
Coach notes: ${user.ai_notes || 'none'}.
Write a warm monthly summary and set a motivating tone for the new month.`,
      );

      await bot.sendMessage(user.telegram_chat_id, message);
      logSent(user.id, 'monthly_progress');
      console.log(`[Proactive] Monthly progress sent to ${user.username}`);
    } catch (err) {
      console.error(`[Proactive] Monthly progress failed for ${user.username}:`, (err as Error).message);
    }
  }
}

// Wednesday mid-week nudge: only if 0 sessions so far this week
async function sendMidWeekNudge(bot: TelegramBot): Promise<void> {
  const users = getAllLinkedUsers();
  for (const user of users) {
    try {
      if (trainedThisWeek(user.id)) continue; // already trained — no nudge needed
      if (wasRecentlySent(user.id, 'midweek_nudge', 144)) continue; // once per week max

      const message = await generateMessage(
        `You are a personal fitness coach doing a mid-week check-in with a client who hasn't trained yet this week.
Be warm and gently encouraging — like a coach noticing they've gone quiet, not scolding.
Keep it 2 sentences. Ask how they're doing and nudge them to get at least one session in before the week is over. No markdown.`,
        `Client: ${user.display_name}.
Goals: ${user.goals || 'general fitness'}.
Current program: ${user.current_program ? JSON.parse(user.current_program).workoutName : 'none'}.
Coach notes: ${user.ai_notes || 'none'}.
It is Wednesday and they haven't logged any workouts this week yet.`,
      );

      await bot.sendMessage(user.telegram_chat_id, message);
      logSent(user.id, 'midweek_nudge');
      console.log(`[Proactive] Mid-week nudge sent to ${user.username}`);
    } catch (err) {
      console.error(`[Proactive] Mid-week nudge failed for ${user.username}:`, (err as Error).message);
    }
  }
}

// 8 PM: nutrition gap alert — trained today but logged 0 meals
async function sendNutritionGapAlerts(bot: TelegramBot): Promise<void> {
  const users = getAllLinkedUsers();
  for (const user of users) {
    try {
      if (!trainedToday(user.id)) continue;           // only bother if they actually trained
      if (mealsLoggedToday(user.id) > 0) continue;    // already logging food
      if (wasRecentlySent(user.id, 'nutrition_gap', 20)) continue;

      const message = await generateMessage(
        `You are a personal fitness coach reminding a client to log their food after training via Telegram.
Keep it very short (1-2 sentences), casual and light — not preachy. Remind them that post-workout nutrition matters for recovery. No markdown.`,
        `Client: ${user.display_name}.
Goals: ${user.goals || 'general fitness'}.
They trained today but haven't logged any meals. Remind them to eat and track it.`,
      );

      await bot.sendMessage(user.telegram_chat_id, message);
      logSent(user.id, 'nutrition_gap');
      console.log(`[Proactive] Nutrition gap alert sent to ${user.username}`);
    } catch (err) {
      console.error(`[Proactive] Nutrition gap alert failed for ${user.username}:`, (err as Error).message);
    }
  }
}

// Rest day mobility routine — 10 AM on non-training days
async function sendRestDayMobility(bot: TelegramBot): Promise<void> {
  const users = getAllLinkedUsers();
  for (const user of users) {
    try {
      if (isTodayTrainingDay(user.training_days)) continue; // skip training days
      if (wasRecentlySent(user.id, 'rest_day_mobility', 20)) continue;

      const message = await generateMessage(
        `You are a personal fitness coach sending a rest day mobility routine via Telegram.
Write a short, practical 5-minute mobility routine (3-4 exercises with hold times).
Make it feel like a gift, not homework. Keep it warm, encouraging, and concise. No markdown headers, no bullet points — just plain text flowing naturally.`,
        `Client: ${user.display_name}.
Goals: ${user.goals || 'general fitness'}.
Coach notes: ${user.ai_notes || 'none'}.
Today is a rest day for them. Send a short mobility/stretching routine that fits their training focus and any known injuries.`,
      );

      await bot.sendMessage(user.telegram_chat_id, message);
      logSent(user.id, 'rest_day_mobility');
      console.log(`[Proactive] Rest day mobility sent to ${user.username}`);
    } catch (err) {
      console.error(`[Proactive] Rest day mobility failed for ${user.username}:`, (err as Error).message);
    }
  }
}

// Weekly educational tip — Thursdays 7 PM
const EDUCATION_TOPICS = [
  'progressive overload and why adding weight/reps each week is the #1 driver of muscle growth',
  'sleep and muscle recovery — why 7-9 hours is as important as the workout itself',
  'protein timing — does the anabolic window actually matter?',
  'the difference between DOMS and actual injury pain — how to tell them apart',
  'deload weeks — the science of why going lighter makes you stronger long-term',
  'the role of carbohydrates around training — pre and post-workout fueling',
  'rate of perceived exertion vs heart rate — which is actually more useful for training?',
  'why consistency beats intensity — the math of showing up 3x/week for a year',
  'hydration and performance — how even mild dehydration affects strength',
  'mental warm-up — visualisation and priming techniques real athletes use',
];

async function sendEducationalTip(bot: TelegramBot): Promise<void> {
  const users = getAllLinkedUsers();
  const topic = EDUCATION_TOPICS[new Date().getDate() % EDUCATION_TOPICS.length];

  for (const user of users) {
    try {
      if (wasRecentlySent(user.id, 'educational_tip', 144)) continue; // once per week

      const message = await generateMessage(
        `You are a knowledgeable personal trainer sharing a weekly educational tip via Telegram.
Explain the topic in 3-4 sentences using plain language — like you're texting a friend, not writing an article.
Be evidence-based but conversational. End with one concrete actionable takeaway. No markdown.`,
        `Client: ${user.display_name}. Goals: ${user.goals || 'general fitness'}.
This week's topic: ${topic}.
Write a short, genuinely useful educational message on this topic.`,
      );

      await bot.sendMessage(user.telegram_chat_id, message);
      logSent(user.id, 'educational_tip');
      console.log(`[Proactive] Educational tip sent to ${user.username}`);
    } catch (err) {
      console.error(`[Proactive] Educational tip failed for ${user.username}:`, (err as Error).message);
    }
  }
}

// ─── Scheduler ────────────────────────────────────────────────────────────────

export function startProactiveService(bot: TelegramBot): void {
  // Existing jobs
  cron.schedule('0 19 * * *', () => {
    console.log('[Proactive] Running workout reminder check...');
    sendWorkoutReminders(bot).catch(console.error);
  });

  cron.schedule('0 10 * * *', () => {
    console.log('[Proactive] Running injury follow-up check...');
    sendInjuryFollowups(bot).catch(console.error);
  });

  cron.schedule('0 9 * * *', () => {
    console.log('[Proactive] Running missed workout follow-up check...');
    sendMissedWorkoutFollowups(bot).catch(console.error);
  });

  cron.schedule('0 8 * * 1', () => {
    console.log('[Proactive] Running deload suggestion check...');
    sendDeloadSuggestions(bot).catch(console.error);
  });

  // New jobs
  cron.schedule('0 9 * * 0', () => {
    console.log('[Proactive] Running Sunday weekly check-in...');
    sendWeeklyCheckin(bot).catch(console.error);
  });

  cron.schedule('0 10 1 * *', () => {
    console.log('[Proactive] Running monthly progress report...');
    sendMonthlyProgressReport(bot).catch(console.error);
  });

  cron.schedule('0 12 * * 3', () => {
    console.log('[Proactive] Running mid-week nudge check...');
    sendMidWeekNudge(bot).catch(console.error);
  });

  cron.schedule('0 20 * * *', () => {
    console.log('[Proactive] Running nutrition gap alert check...');
    sendNutritionGapAlerts(bot).catch(console.error);
  });

  cron.schedule('0 10 * * *', () => {
    console.log('[Proactive] Running rest day mobility check...');
    sendRestDayMobility(bot).catch(console.error);
  });

  cron.schedule('0 19 * * 4', () => {
    console.log('[Proactive] Running educational tip...');
    sendEducationalTip(bot).catch(console.error);
  });

  console.log(
    'Proactive service started\n' +
    '  Workout reminder : 7 PM daily\n' +
    '  Injury follow-up : 10 AM daily\n' +
    '  Missed workout   : 9 AM daily\n' +
    '  Deload suggestion: Mon 8 AM\n' +
    '  Weekly check-in  : Sun 9 AM\n' +
    '  Monthly report   : 1st of month 10 AM\n' +
    '  Mid-week nudge   : Wed 12 PM\n' +
    '  Nutrition gap    : 8 PM daily\n' +
    '  Rest day mobility: 10 AM (non-training days)\n' +
    '  Educational tip  : Thu 7 PM',
  );
}
