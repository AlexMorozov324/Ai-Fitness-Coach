import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { asyncHandler } from '../middleware/asyncHandler';
import { getDb } from '../db/client';
import { estimateMealMacros, generateMealPlan } from '../services/aiService';
import { loadProfile, today } from '../util';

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
  const date = (req.query.date as string) || today();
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

  const macros =
    calories == null
      ? await estimateMealMacros(mealDescription)
      : { calories, proteinG: proteinG ?? null, carbsG: carbsG ?? null, fatG: fatG ?? null };

  const day = date || today();
  const result = getDb().prepare(`
    INSERT INTO nutrition_logs (user_id, date, meal_description, calories, protein_g, carbs_g, fat_g)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(req.user!.userId, day, mealDescription, macros.calories, macros.proteinG, macros.carbsG, macros.fatG);

  res.json({
    id: result.lastInsertRowid,
    calories: macros.calories,
    protein_g: macros.proteinG,
    carbs_g: macros.carbsG,
    fat_g: macros.fatG,
  });
}));

// POST /api/nutrition/meal-plan  — generate a full-day meal plan with AI
nutritionRouter.post('/meal-plan', asyncHandler(async (req: AuthRequest, res: Response) => {
  const profile = loadProfile(req.user!.userId);
  if (!profile) { res.status(404).json({ error: 'Profile not found' }); return; }

  const plan = await generateMealPlan(profile);
  if (!plan) { res.status(400).json({ error: 'Set nutrition targets in your profile first.' }); return; }
  res.json(plan);
}));

// DELETE /api/nutrition/:id
nutritionRouter.delete('/:id', (req: AuthRequest, res: Response) => {
  const db = getDb();
  db.prepare('DELETE FROM nutrition_logs WHERE id = ? AND user_id = ?')
    .run(Number(req.params.id), req.user!.userId);
  res.json({ success: true });
});
