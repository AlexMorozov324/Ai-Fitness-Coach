import TelegramBot from 'node-telegram-bot-api';
import bcrypt from 'bcryptjs';
import { getDb } from '../db/client';
import { generateDebrief, chat, extractFacts, calculateNutritionTargets } from './aiService';
import { WorkoutSession, WorkoutProgram, UserProfile } from '../types';

type DbUser = {
  id: number;
  username: string;
  display_name: string;
  password_hash: string;
  telegram_chat_id: string | null;
};

type DbProfile = {
  current_program: string | null;
  goals: string;
  fitness_level: string;
  medical_issues: string | null;
};

function getFullProfile(userId: number): UserProfile | undefined {
  const db = getDb();
  const row = db.prepare(
    `SELECT u.display_name, u.username, p.*
     FROM profiles p JOIN users u ON u.id = p.user_id
     WHERE p.user_id = ?`
  ).get(userId) as Record<string, unknown> | undefined;
  if (!row) return undefined;
  return {
    userId: String(userId),
    displayName: row.display_name as string,
    age: (row.age as string) || undefined,
    height: (row.height as string) || undefined,
    weight: (row.weight as string) || undefined,
    fitnessLevel: (row.fitness_level as string) || undefined,
    medicalIssues: (row.medical_issues as string) || undefined,
    availableEquipment: (row.available_equipment as string) || undefined,
    timeCommitment: (row.time_commitment as string) || undefined,
    goals: (row.goals as string) || '',
    currentProgram: row.current_program ? JSON.parse(row.current_program as string) : undefined,
    lastAnalysisDate: (row.last_analysis_date as string) || '',
  };
}

function getRecentSessions(userId: number): WorkoutSession[] {
  const db = getDb();
  const rows = db.prepare(
    'SELECT * FROM workout_sessions WHERE user_id = ? ORDER BY date DESC LIMIT 5'
  ).all(userId) as Record<string, unknown>[];
  return rows.map((row) => ({
    id: row.id as string,
    userId: String(userId),
    date: row.date as string,
    totalDurationSeconds: row.total_duration_seconds as number,
    programName: (row.program_name as string) || undefined,
    exercises: JSON.parse((row.exercises as string) || '[]'),
  }));
}

function getChatHistory(userId: number): Array<{ role: string; text: string }> {
  const db = getDb();
  return db.prepare(
    "SELECT role, text FROM chat_messages WHERE user_id = ? AND source = 'telegram' ORDER BY created_at ASC, id ASC LIMIT 40"
  ).all(userId) as Array<{ role: string; text: string }>;
}

function persistMessages(userId: number, userText: string, modelText: string): void {
  const db = getDb();
  const stmt = db.prepare("INSERT INTO chat_messages (user_id, role, text, source) VALUES (?, ?, ?, 'telegram')");
  stmt.run(userId, 'user', userText);
  stmt.run(userId, 'model', modelText);
}

function getAiNotes(userId: number): string {
  const db = getDb();
  const row = db.prepare('SELECT ai_notes FROM profiles WHERE user_id = ?').get(userId) as { ai_notes: string | null } | undefined;
  return row?.ai_notes || '';
}

function updateAiNotes(userId: number, notes: string): void {
  const db = getDb();
  db.prepare('UPDATE profiles SET ai_notes = ?, updated_at = datetime(\'now\') WHERE user_id = ?').run(notes, userId);
}

// Extract a body weight in kg from a free-text message
function extractWeightKg(text: string): number | null {
  const patterns = [
    /\b(\d+(?:\.\d+)?)\s*kg\b/i,
    /\b(\d+(?:\.\d+)?)\s*kilo(?:gram)?s?\b/i,
    /(?:weigh(?:ing|s)?|weight)[:\s]+(\d+(?:\.\d+)?)/i,
    /(?:i'?m|i am|now|currently)\s+(?:at\s+)?(\d+(?:\.\d+)?)\s*(?:kg|kilo)/i,
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m) {
      const val = parseFloat(m[1]);
      if (val >= 30 && val <= 300) return val; // sanity bounds
    }
  }
  return null;
}

// Resolve a Telegram chat ID to a linked user, or null
function getUserByChatId(chatId: number): (DbUser & DbProfile) | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT u.*, p.current_program, p.goals, p.fitness_level, p.medical_issues
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       WHERE u.telegram_chat_id = ?`,
    )
    .get(String(chatId)) as (DbUser & DbProfile) | undefined;
  return row ?? null;
}

function fmtProgram(program: WorkoutProgram): string {
  const warmup = program.warmup?.length ? `\n🔥 Warmup: ${program.warmup.join(', ')}` : '';
  const exercises = program.exercises
    .map((e) => `  • ${e.name} — ${e.sets}×${e.reps} reps (rest ${e.restSeconds}s)\n    💡 ${e.coachNotes}`)
    .join('\n');
  return `*${program.workoutName}*${warmup}\n\n${exercises}`;
}

// ─── notifyUser: called from other routes to push a message to a linked user ──
let _activeBotRef: TelegramBot | null = null;
let _botUsername: string | null = null;

export function getBotUsername(): string | null {
  return _botUsername;
}

export function notifyUser(userId: number, message: string): void {
  if (!_activeBotRef) return;
  const db = getDb();
  const row = db.prepare('SELECT telegram_chat_id FROM users WHERE id = ?')
    .get(userId) as { telegram_chat_id: string | null } | undefined;
  if (!row?.telegram_chat_id) return;
  _activeBotRef.sendMessage(row.telegram_chat_id, message).catch(() => {});
}

export function startTelegramBot(): TelegramBot | null {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.warn('TELEGRAM_BOT_TOKEN not set — Telegram bot disabled.');
    return null;
  }

  const bot = new TelegramBot(token, { polling: true });
  _activeBotRef = bot;
  bot.getMe().then((me) => { _botUsername = `@${me.username}`; }).catch(() => {});
  console.log('Telegram bot started (polling)');

  // /start
  bot.onText(/\/start/, (msg) => {
    const chatId = msg.chat.id;
    const user = getUserByChatId(chatId);
    if (user) {
      bot.sendMessage(chatId, `Welcome back, *${user.display_name}*! 💪\n\nCommands:\n/program — view your workout\n/checkin — log how you feel\n/debrief — last session review\n/weight — log body weight\n/unlink — disconnect this account`, { parse_mode: 'Markdown' });
    } else {
      bot.sendMessage(chatId, `👋 Welcome to *AI Gym Trainer*!\n\nTo get started, link your account:\n\`/link username password\``, { parse_mode: 'Markdown' });
    }
  });

  // /link username password
  bot.onText(/\/link (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const parts = match![1].trim().split(/\s+/);
    if (parts.length < 2) {
      bot.sendMessage(chatId, '❌ Usage: `/link username password`', { parse_mode: 'Markdown' });
      return;
    }
    const [username, password] = parts;
    const db = getDb();

    const user = db
      .prepare('SELECT * FROM users WHERE username = ?')
      .get(username.trim()) as DbUser | undefined;

    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
      bot.sendMessage(chatId, '❌ Invalid username or password.');
      return;
    }

    // Check if another Telegram account is already linked to this user
    if (user.telegram_chat_id && user.telegram_chat_id !== String(chatId)) {
      bot.sendMessage(chatId, '⚠️ This account is already linked to a different Telegram account. Use /unlink there first.');
      return;
    }

    db.prepare('UPDATE users SET telegram_chat_id = ? WHERE id = ?').run(String(chatId), user.id);
    bot.sendMessage(chatId, `✅ Linked! Welcome, *${user.display_name}*! 🎉\n\nCommands:\n/program — view your workout\n/checkin — log how you feel\n/debrief — last session review\n/weight — log body weight`, { parse_mode: 'Markdown' });
  });

  // /unlink
  bot.onText(/\/unlink/, (msg) => {
    const chatId = msg.chat.id;
    const db = getDb();
    db.prepare('UPDATE users SET telegram_chat_id = NULL WHERE telegram_chat_id = ?').run(String(chatId));
    bot.sendMessage(chatId, '✅ Account unlinked. Use /link to connect again.');
  });

  // /program
  bot.onText(/\/program/, (msg) => {
    const chatId = msg.chat.id;
    const user = getUserByChatId(chatId);
    if (!user) { bot.sendMessage(chatId, '❌ Not linked. Use `/link username password`', { parse_mode: 'Markdown' }); return; }

    if (!user.current_program) {
      bot.sendMessage(chatId, "You don't have an active program yet. Ask the Coach AI in the app to create one!");
      return;
    }
    const program = JSON.parse(user.current_program) as WorkoutProgram;
    bot.sendMessage(chatId, fmtProgram(program), { parse_mode: 'Markdown' });
  });

  // /debrief
  bot.onText(/\/debrief/, async (msg) => {
    const chatId = msg.chat.id;
    const user = getUserByChatId(chatId);
    if (!user) { bot.sendMessage(chatId, '❌ Not linked. Use `/link username password`', { parse_mode: 'Markdown' }); return; }

    bot.sendMessage(chatId, '⏳ Generating your debrief...');

    const db = getDb();
    const rows = db
      .prepare('SELECT * FROM workout_sessions WHERE user_id = ? ORDER BY date DESC LIMIT 2')
      .all(user.id) as Record<string, unknown>[];

    if (rows.length === 0) {
      bot.sendMessage(chatId, "No sessions recorded yet. Complete a workout first!");
      return;
    }

    const toSession = (row: Record<string, unknown>): WorkoutSession => ({
      id: row.id as string,
      userId: user.username,
      date: row.date as string,
      totalDurationSeconds: row.total_duration_seconds as number,
      programName: (row.program_name as string) || undefined,
      exercises: JSON.parse((row.exercises as string) || '[]'),
    });

    const current = toSession(rows[0]);
    const previous = rows[1] ? toSession(rows[1]) : null;

    const today = new Date().toISOString().slice(0, 10);
    const checkinRow = db
      .prepare('SELECT * FROM daily_checkins WHERE user_id = ? AND date = ?')
      .get(user.id, today) as Record<string, unknown> | undefined;

    const checkin = checkinRow
      ? { sleepQuality: checkinRow.sleep_quality as number, energyLevel: checkinRow.energy_level as number, soreness: checkinRow.soreness_level as number }
      : null;

    try {
      const debrief = await generateDebrief(current, previous, checkin, []);
      bot.sendMessage(chatId, `🤖 *Coach's Debrief*\n\n${debrief}`, { parse_mode: 'Markdown' });
    } catch {
      bot.sendMessage(chatId, '❌ Could not generate debrief right now. Try again later.');
    }
  });

  // /checkin — interactive sliders via inline keyboard
  const checkinState: Map<number, { step: 'sleep' | 'energy' | 'soreness'; sleep?: number; energy?: number }> = new Map();

  bot.onText(/\/checkin/, (msg) => {
    const chatId = msg.chat.id;
    const user = getUserByChatId(chatId);
    if (!user) { bot.sendMessage(chatId, '❌ Not linked. Use `/link username password`', { parse_mode: 'Markdown' }); return; }

    checkinState.set(chatId, { step: 'sleep' });
    bot.sendMessage(chatId, '😴 *Sleep quality last night?*\nRate 1 (terrible) to 5 (amazing):', {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [[1, 2, 3, 4, 5].map((n) => ({ text: String(n), callback_data: `checkin_sleep_${n}` }))],
      },
    });
  });

  bot.on('callback_query', async (query) => {
    const chatId = query.message!.chat.id;
    const data = query.data || '';
    const user = getUserByChatId(chatId);
    if (!user) return;

    // Weight logging callback
    if (data.startsWith('weight_unit_')) {
      // handled below
    }

    if (data.startsWith('checkin_sleep_')) {
      const sleep = Number(data.split('_')[2]);
      checkinState.set(chatId, { step: 'energy', sleep });
      bot.answerCallbackQuery(query.id);
      bot.editMessageText(`😴 Sleep: ${sleep}/5\n\n⚡ *Energy level today?*\nRate 1 (exhausted) to 5 (fired up):`, {
        chat_id: chatId,
        message_id: query.message!.message_id,
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [[1, 2, 3, 4, 5].map((n) => ({ text: String(n), callback_data: `checkin_energy_${n}` }))],
        },
      });
      return;
    }

    if (data.startsWith('checkin_energy_')) {
      const energy = Number(data.split('_')[2]);
      const state = checkinState.get(chatId);
      if (!state) return;
      checkinState.set(chatId, { ...state, step: 'soreness', energy });
      bot.answerCallbackQuery(query.id);
      bot.editMessageText(`😴 Sleep: ${state.sleep}/5 · ⚡ Energy: ${energy}/5\n\n💪 *Muscle soreness?*\nRate 1 (none) to 5 (very sore):`, {
        chat_id: chatId,
        message_id: query.message!.message_id,
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [[1, 2, 3, 4, 5].map((n) => ({ text: String(n), callback_data: `checkin_soreness_${n}` }))],
        },
      });
      return;
    }

    if (data.startsWith('checkin_soreness_')) {
      const soreness = Number(data.split('_')[2]);
      const state = checkinState.get(chatId);
      if (!state || !state.sleep || !state.energy) return;
      checkinState.delete(chatId);
      bot.answerCallbackQuery(query.id);

      const db = getDb();
      const today = new Date().toISOString().slice(0, 10);
      db.prepare(`
        INSERT INTO daily_checkins (user_id, date, sleep_quality, energy_level, soreness_level)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id, date) DO UPDATE SET
          sleep_quality = excluded.sleep_quality,
          energy_level = excluded.energy_level,
          soreness_level = excluded.soreness_level
      `).run(user.id, today, state.sleep, state.energy, soreness);

      // Rest day recommendation
      let recommendation = '';
      if (soreness >= 4 && state.energy <= 2) {
        recommendation = '\n\n⚠️ *Rest day recommended* — high soreness + low energy. Listen to your body today!';
      } else if (soreness >= 4) {
        recommendation = '\n\n💡 *High soreness detected* — consider a light session or active recovery today.';
      } else if (state.energy >= 4 && state.sleep >= 4) {
        recommendation = '\n\n🔥 *You\'re primed to train!* Great sleep and energy — make it count!';
      }

      bot.editMessageText(
        `✅ *Check-in saved!*\n\n😴 Sleep: ${state.sleep}/5 · ⚡ Energy: ${state.energy}/5 · 💪 Soreness: ${soreness}/5${recommendation}`,
        { chat_id: chatId, message_id: query.message!.message_id, parse_mode: 'Markdown' },
      );
      return;
    }
  });

  // /weight [value]
  bot.onText(/\/weight(.*)/, (msg, match) => {
    const chatId = msg.chat.id;
    const user = getUserByChatId(chatId);
    if (!user) { bot.sendMessage(chatId, '❌ Not linked. Use `/link username password`', { parse_mode: 'Markdown' }); return; }

    const arg = match![1].trim();
    const value = parseFloat(arg);

    if (isNaN(value) || value <= 0) {
      bot.sendMessage(chatId, '⚖️ Usage: `/weight 75.5` (in kg)', { parse_mode: 'Markdown' });
      return;
    }

    const db = getDb();
    const today = new Date().toISOString().slice(0, 10);
    db.prepare(`
      INSERT INTO body_weight_logs (user_id, date, weight_kg)
      VALUES (?, ?, ?)
      ON CONFLICT(user_id, date) DO UPDATE SET weight_kg = excluded.weight_kg
    `).run(user.id, today, value);

    // Show trend vs last log
    const prev = db
      .prepare('SELECT weight_kg, date FROM body_weight_logs WHERE user_id = ? AND date < ? ORDER BY date DESC LIMIT 1')
      .get(user.id, today) as { weight_kg: number; date: string } | undefined;

    let trend = '';
    if (prev) {
      const diff = value - prev.weight_kg;
      const sign = diff > 0 ? '+' : '';
      trend = `\nVs last log (${prev.date}): *${sign}${diff.toFixed(1)} kg*`;
    }

    bot.sendMessage(chatId, `✅ Weight logged: *${value} kg*${trend}`, { parse_mode: 'Markdown' });
  });

  // /log <meal description>  — log a meal with AI macro estimation
  bot.onText(/\/log (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const user = getUserByChatId(chatId);
    if (!user) { bot.sendMessage(chatId, '❌ Not linked. Use `/link username password`', { parse_mode: 'Markdown' }); return; }

    const mealDescription = match![1].trim();
    bot.sendMessage(chatId, '🍽 Estimating macros...');

    try {
      const ai = new (await import('openai')).default({ apiKey: process.env.OPENAI_API_KEY });
      const resp = await ai.chat.completions.create({
        model: 'gpt-5-nano',
        messages: [
          { role: 'system', content: 'Estimate macros for a meal. Return ONLY valid JSON: { "calories": number, "protein_g": number, "carbs_g": number, "fat_g": number }. No markdown.' },
          { role: 'user', content: `Meal: ${mealDescription}` },
        ],
        response_format: { type: 'json_object' },
      });

      const macros = JSON.parse(resp.choices[0]?.message?.content || '{}');
      const db = getDb();
      const today = new Date().toISOString().slice(0, 10);

      db.prepare('INSERT INTO nutrition_logs (user_id, date, meal_description, calories, protein_g, carbs_g, fat_g) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(user.id, today, mealDescription, macros.calories, macros.protein_g, macros.carbs_g, macros.fat_g);

      // Get today's totals
      const totals = db.prepare('SELECT SUM(calories) AS cal, SUM(protein_g) AS pro, SUM(carbs_g) AS carb, SUM(fat_g) AS fat FROM nutrition_logs WHERE user_id = ? AND date = ?')
        .get(user.id, today) as { cal: number; pro: number; carb: number; fat: number };

      // Get targets from profile
      const targets = db.prepare('SELECT daily_calories, daily_protein_g, daily_carbs_g, daily_fat_g FROM profiles WHERE user_id = ?')
        .get(user.id) as { daily_calories: number | null; daily_protein_g: number | null; daily_carbs_g: number | null; daily_fat_g: number | null };

      const targetLine = targets?.daily_calories
        ? `\nTarget: ${Math.round(totals.cal)}/${targets.daily_calories} kcal | ${Math.round(totals.pro)}/${targets.daily_protein_g}g protein`
        : `\nToday total: ${Math.round(totals.cal)} kcal | ${Math.round(totals.pro)}g protein`;

      bot.editMessageText(
        `✅ Logged: ${mealDescription}\n~${macros.calories} kcal | ${macros.protein_g}g protein | ${macros.carbs_g}g carbs | ${macros.fat_g}g fat${targetLine}`,
        { chat_id: chatId, message_id: msg.message_id + 1 }
      ).catch(() => bot.sendMessage(chatId, `✅ Logged: ${mealDescription}\n~${macros.calories} kcal | ${macros.protein_g}g protein${targetLine}`));
    } catch {
      bot.sendMessage(chatId, '❌ Could not estimate macros. Try again.');
    }
  });

  // /nutrition  — show today's nutrition summary
  bot.onText(/\/nutrition/, (msg) => {
    const chatId = msg.chat.id;
    const user = getUserByChatId(chatId);
    if (!user) { bot.sendMessage(chatId, '❌ Not linked.'); return; }

    const db = getDb();
    const today = new Date().toISOString().slice(0, 10);
    const meals = db.prepare('SELECT meal_description, calories, protein_g, carbs_g, fat_g FROM nutrition_logs WHERE user_id = ? AND date = ? ORDER BY created_at ASC')
      .all(user.id, today) as Array<{ meal_description: string; calories: number; protein_g: number; carbs_g: number; fat_g: number }>;

    if (meals.length === 0) {
      bot.sendMessage(chatId, `No meals logged today. Use /log [meal description] to start tracking.`);
      return;
    }

    const totals = { cal: 0, pro: 0, carb: 0, fat: 0 };
    const lines = meals.map((m) => {
      totals.cal += m.calories || 0;
      totals.pro += m.protein_g || 0;
      totals.carb += m.carbs_g || 0;
      totals.fat += m.fat_g || 0;
      return `  • ${m.meal_description} (~${Math.round(m.calories || 0)} kcal)`;
    });

    const targets = db.prepare('SELECT daily_calories, daily_protein_g FROM profiles WHERE user_id = ?')
      .get(user.id) as { daily_calories: number | null; daily_protein_g: number | null };

    const targetLine = targets?.daily_calories
      ? `\nTarget: ${Math.round(totals.cal)}/${targets.daily_calories} kcal | ${Math.round(totals.pro)}/${targets.daily_protein_g}g protein`
      : `\nTotal: ${Math.round(totals.cal)} kcal | ${Math.round(totals.pro)}g protein | ${Math.round(totals.carb)}g carbs | ${Math.round(totals.fat)}g fat`;

    bot.sendMessage(chatId, `Today's meals:\n${lines.join('\n')}${targetLine}`);
  });

  // /help
  bot.onText(/\/help/, (msg) => {
    const chatId = msg.chat.id;
    bot.sendMessage(chatId,
      `*AI Gym Trainer Bot*\n\n` +
      `/link username password — connect your account\n` +
      `/program — view your active workout\n` +
      `/checkin — log sleep, energy & soreness\n` +
      `/debrief — AI review of your last session\n` +
      `/weight 75.5 — log your body weight (kg)\n` +
      `/log grilled chicken with rice — log a meal (AI estimates macros)\n` +
      `/nutrition — today's nutrition summary\n` +
      `/unlink — disconnect this Telegram account\n` +
      `/help — show this message`,
      { parse_mode: 'Markdown' },
    );
  });

  // --- Free-text: route through Gemini chat (same as web ChatView) ---
  bot.on('message', async (msg) => {
    const chatId = msg.chat.id;
    const text = msg.text?.trim();

    // Ignore commands — they're handled by onText handlers above
    if (!text || text.startsWith('/')) return;

    const user = getUserByChatId(chatId);
    if (!user) {
      bot.sendMessage(chatId, '❌ Please link your account first: `/link username password`', { parse_mode: 'Markdown' });
      return;
    }

    // Show typing indicator
    bot.sendChatAction(chatId, 'typing');

    const profile = getFullProfile(user.id);
    const sessions = getRecentSessions(user.id);
    // Telegram uses its own separate history
    const history = getChatHistory(user.id);
    // Attach ai_notes to profile so the AI reads it as shared context
    const aiNotes = getAiNotes(user.id);
    if (profile) (profile as UserProfile & { aiNotes?: string }).aiNotes = aiNotes;

    try {
      const result = await chat(text, history, profile, sessions, { userId: user.id });

      // If AI saved a new program, update the DB and recalculate nutrition targets
      if (result.savedProgram) {
        const db = getDb();
        db.prepare(`
          UPDATE profiles SET
            current_program = ?,
            last_analysis_date = datetime('now'),
            updated_at = datetime('now')
          WHERE user_id = ?
        `).run(JSON.stringify(result.savedProgram), user.id);

        const updatedProfile = profile ? { ...profile, currentProgram: result.savedProgram } : undefined;
        if (updatedProfile) {
          calculateNutritionTargets(updatedProfile).then((targets) => {
            if (!targets) return;
            db.prepare(`UPDATE profiles SET daily_calories = ?, daily_protein_g = ?, daily_carbs_g = ?, daily_fat_g = ? WHERE user_id = ?`)
              .run(targets.calories, targets.proteinG, targets.carbsG, targets.fatG, user.id);
            console.log(`[Telegram] Nutrition targets updated for user ${user.username}`);
          }).catch((err) => console.error('[Telegram] Nutrition recalc failed:', err.message));
        }
      }

      persistMessages(user.id, text, result.reply);

      // Auto-detect weight mention → update profile weight + body_weight_logs + recalc nutrition
      const mentionedWeight = extractWeightKg(text);
      if (mentionedWeight) {
        const db = getDb();
        const today = new Date().toISOString().slice(0, 10);
        db.prepare(`
          INSERT INTO body_weight_logs (user_id, date, weight_kg)
          VALUES (?, ?, ?)
          ON CONFLICT(user_id, date) DO UPDATE SET weight_kg = excluded.weight_kg
        `).run(user.id, today, mentionedWeight);
        db.prepare('UPDATE profiles SET weight = ?, updated_at = datetime(\'now\') WHERE user_id = ?')
          .run(`${mentionedWeight}kg`, user.id);

        if (profile) {
          const updatedProfile = {
            ...profile,
            weight: `${mentionedWeight}kg`,
            currentProgram: result.savedProgram ?? profile.currentProgram,
          };
          calculateNutritionTargets(updatedProfile).then((targets) => {
            if (!targets) return;
            db.prepare(`UPDATE profiles SET daily_calories = ?, daily_protein_g = ?, daily_carbs_g = ?, daily_fat_g = ? WHERE user_id = ?`)
              .run(targets.calories, targets.proteinG, targets.carbsG, targets.fatG, user.id);
            console.log(`[Telegram] Weight updated to ${mentionedWeight}kg, nutrition targets recalculated for ${user.username}`);
          }).catch((err) => console.error('[Telegram] Weight-triggered nutrition recalc failed:', err.message));
        }
      }

      // Extract key facts and update shared brain
      extractFacts(text, result.reply, aiNotes)
        .then((updatedNotes) => {
          if (updatedNotes !== aiNotes) updateAiNotes(user.id, updatedNotes);
        })
        .catch(() => {});

      // Travel detection — if user mentions traveling, proactively offer a travel workout
      const travelKeywords = ['travel', 'traveling', 'hotel', 'flight', 'trip', 'away', 'airport', 'abroad'];
      const mentionsTravel = travelKeywords.some((k) => text.toLowerCase().includes(k));
      if (mentionsTravel && !result.reply.toLowerCase().includes('hotel') && !result.savedProgram) {
        setTimeout(() => {
          bot.sendMessage(chatId,
            "Heads up — if you want a custom workout adapted for your travel situation (hotel gym, no equipment, limited space), just say the word and I'll put one together for you right now.",
          );
        }, 2000);
      }

      // Strip all markdown — Telegram's parser is strict and Gemini often produces unclosed tokens
      const replyText = result.reply
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1: $2') // [text](url) → text: url
        .replace(/\*\*(.+?)\*\*/g, '$1')  // bold
        .replace(/\*(.+?)\*/g, '$1')       // italic
        .replace(/__(.+?)__/g, '$1')       // underline
        .replace(/_(.+?)_/g, '$1')         // italic
        .replace(/`{1,3}[^`]*`{1,3}/g, (m) => m.replace(/`/g, ''))  // code
        .replace(/#{1,6}\s/g, '');         // headings

      bot.sendMessage(chatId, replyText, { disable_web_page_preview: true });
    } catch (err) {
      console.error('[Telegram] chat error:', err);
      bot.sendMessage(chatId, "Sorry, I couldn't reach the AI right now. Try again in a moment.");
    }
  });

  // --- Voice messages: transcribe with Whisper then route through chat ---
  bot.on('voice', async (msg) => {
    const chatId = msg.chat.id;
    const user = getUserByChatId(chatId);
    if (!user) {
      bot.sendMessage(chatId, '❌ Please link your account first: /link username password');
      return;
    }

    bot.sendChatAction(chatId, 'typing');

    try {
      const fileLink = await bot.getFileLink(msg.voice!.file_id);
      const fetchRes = await fetch(fileLink);
      const buffer = Buffer.from(await fetchRes.arrayBuffer());

      const { toFile } = await import('openai');
      const audioFile = await toFile(buffer, 'voice.ogg', { type: 'audio/ogg' });

      const ai = new (await import('openai')).default({ apiKey: process.env.OPENAI_API_KEY });
      const transcription = await ai.audio.transcriptions.create({
        file: audioFile,
        model: 'whisper-1',
      });

      const text = transcription.text.trim();
      if (!text) { bot.sendMessage(chatId, "Sorry, I couldn't hear that clearly. Try again?"); return; }

      // Echo the transcription so user knows it was understood
      bot.sendMessage(chatId, `🎙 "${text}"`);

      // Route through the same free-text chat pipeline
      const profile = getFullProfile(user.id);
      const sessions = getRecentSessions(user.id);
      const history = getChatHistory(user.id);
      const aiNotes = getAiNotes(user.id);
      if (profile) (profile as UserProfile & { aiNotes?: string }).aiNotes = aiNotes;

      const result = await chat(text, history, profile, sessions, { userId: user.id });

      if (result.savedProgram) {
        const db = getDb();
        db.prepare(`UPDATE profiles SET current_program = ?, last_analysis_date = datetime('now'), updated_at = datetime('now') WHERE user_id = ?`)
          .run(JSON.stringify(result.savedProgram), user.id);
        const updatedProfile = profile ? { ...profile, currentProgram: result.savedProgram } : undefined;
        if (updatedProfile) {
          calculateNutritionTargets(updatedProfile).then((targets) => {
            if (!targets) return;
            db.prepare(`UPDATE profiles SET daily_calories = ?, daily_protein_g = ?, daily_carbs_g = ?, daily_fat_g = ? WHERE user_id = ?`)
              .run(targets.calories, targets.proteinG, targets.carbsG, targets.fatG, user.id);
          }).catch(() => {});
        }
      }

      persistMessages(user.id, text, result.reply);
      const mentionedWeight = extractWeightKg(text);
      if (mentionedWeight) {
        const db = getDb();
        const today = new Date().toISOString().slice(0, 10);
        db.prepare(`INSERT INTO body_weight_logs (user_id, date, weight_kg) VALUES (?, ?, ?) ON CONFLICT(user_id, date) DO UPDATE SET weight_kg = excluded.weight_kg`).run(user.id, today, mentionedWeight);
        db.prepare('UPDATE profiles SET weight = ?, updated_at = datetime(\'now\') WHERE user_id = ?').run(`${mentionedWeight}kg`, user.id);
      }
      extractFacts(text, result.reply, aiNotes).then((notes) => { if (notes !== aiNotes) updateAiNotes(user.id, notes); }).catch(() => {});

      const replyText = result.reply
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1: $2')
        .replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1')
        .replace(/__(.+?)__/g, '$1').replace(/_(.+?)_/g, '$1')
        .replace(/`{1,3}[^`]*`{1,3}/g, (m) => m.replace(/`/g, '')).replace(/#{1,6}\s/g, '');

      bot.sendMessage(chatId, replyText, { disable_web_page_preview: true });
    } catch (err) {
      console.error('[Telegram] Whisper error:', (err as Error).message);
      bot.sendMessage(chatId, "Sorry, I had trouble processing that voice message. Try typing instead.");
    }
  });

  bot.on('polling_error', (err) => {
    console.error('[Telegram] polling error:', err.message);
  });

  return bot;
}
