import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { asyncHandler } from '../middleware/asyncHandler';
import { getDb } from '../db/client';
import OpenAI from 'openai';
import { generateMealPlan } from '../services/aiService';
import { UserProfile } from '../types';

export const nutritionRouter = Router();
nutritionRouter.use(authMiddleware);

type NutritionRow = {
  id: number;
  date: string;
  meal_description: string;
  calories: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  created_at: string;
};

// GET /api/nutrition?date=YYYY-MM-DD  (defaults to today)
nutritionRouter.get('/', (req: AuthRequest, res: Response) => {
  const db = getDb();
  const date = (req.query.date as string) || new Date().toISOString().slice(0, 10);
  const rows = db
    .prepare('SELECT * FROM nutrition_logs WHERE user_id = ? AND date = ? ORDER BY created_at ASC')
    .all(req.user!.userId, date) as NutritionRow[];
  res.json(rows);
});

// GET /api/nutrition/history  — last 30 days daily totals
nutritionRouter.get('/history', (req: AuthRequest, res: Response) => {
  const db = getDb();
  const rows = db.prepare(`
    SELECT date,
           SUM(calories)  AS calories,
           SUM(protein_g) AS protein_g,
           SUM(carbs_g)   AS carbs_g,
           SUM(fat_g)     AS fat_g
    FROM nutrition_logs
    WHERE user_id = ? AND date >= date('now', '-30 days')
    GROUP BY date
    ORDER BY date ASC
  `).all(req.user!.userId);
  res.json(rows);
});

// POST /api/nutrition  — log a meal (AI estimates macros from description if not provided)
nutritionRouter.post('/', asyncHandler(async (req: AuthRequest, res: Response) => {
  const { mealDescription, calories, proteinG, carbsG, fatG, date } = req.body as {
    mealDescription?: string;
    calories?: number;
    proteinG?: number;
    carbsG?: number;
    fatG?: number;
    date?: string;
  };

  if (typeof mealDescription !== 'string' || !mealDescription.trim()) {
    res.status(400).json({ error: 'mealDescription is required' });
    return;
  }
  if (mealDescription.length > 1000) {
    res.status(400).json({ error: 'Meal description too long (max 1000 characters)' });
    return;
  }

  let cal = calories ?? null;
  let pro = proteinG ?? null;
  let carb = carbsG ?? null;
  let fat = fatG ?? null;

  // If macros not provided, estimate with AI
  if (cal == null && mealDescription) {
    try {
      const ai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
      const resp = await ai.chat.completions.create({
        model: 'gpt-5-nano',
        messages: [
          {
            role: 'system',
            content: 'You are a nutrition expert. Estimate the macros for a meal description. Return ONLY valid JSON with keys: calories, protein_g, carbs_g, fat_g (all numbers). No markdown, no explanation.',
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
    } catch { /* log without macros if AI fails */ }
  }

  const db = getDb();
  const day = date || new Date().toISOString().slice(0, 10);
  const result = db.prepare(`
    INSERT INTO nutrition_logs (user_id, date, meal_description, calories, protein_g, carbs_g, fat_g)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(req.user!.userId, day, mealDescription, cal, pro, carb, fat);

  res.json({ id: result.lastInsertRowid, calories: cal, protein_g: pro, carbs_g: carb, fat_g: fat });
}));

// POST /api/nutrition/meal-plan  — generate a full-day meal plan with AI
nutritionRouter.post('/meal-plan', asyncHandler(async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const userId = req.user!.userId;

  const row = db.prepare(`
    SELECT u.display_name, p.goals, p.fitness_level, p.daily_calories, p.daily_protein_g,
           p.daily_carbs_g, p.daily_fat_g, p.ai_notes
    FROM profiles p JOIN users u ON u.id = p.user_id
    WHERE p.user_id = ?
  `).get(userId) as Record<string, unknown> | undefined;

  if (!row) { res.status(404).json({ error: 'Profile not found' }); return; }

  const profile = {
    userId: String(userId),
    displayName: row.display_name as string,
    goals: (row.goals as string) || '',
    fitnessLevel: (row.fitness_level as string) || 'Beginner',
    lastAnalysisDate: '',
    dailyCalories: (row.daily_calories as number) || undefined,
    dailyProteinG: (row.daily_protein_g as number) || undefined,
    dailyCarbsG: (row.daily_carbs_g as number) || undefined,
    dailyFatG: (row.daily_fat_g as number) || undefined,
    aiNotes: (row.ai_notes as string) || '',
  } as UserProfile & { dailyCalories?: number; dailyProteinG?: number; dailyCarbsG?: number; dailyFatG?: number; aiNotes?: string };

  try {
    const plan = await generateMealPlan(profile);
    if (!plan) { res.status(400).json({ error: 'Set nutrition targets in your profile first.' }); return; }
    res.json(plan);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
}));

// DELETE /api/nutrition/:id
nutritionRouter.delete('/:id', (req: AuthRequest, res: Response) => {
  const db = getDb();
  db.prepare('DELETE FROM nutrition_logs WHERE id = ? AND user_id = ?')
    .run(Number(req.params.id), req.user!.userId);
  res.json({ success: true });
});
