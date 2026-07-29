import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { getDb } from '../db/client';

export const weightRouter = Router();
weightRouter.use(authMiddleware);

weightRouter.get('/', (req: AuthRequest, res: Response) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT date, weight_kg FROM body_weight_logs WHERE user_id = ? ORDER BY date ASC')
    .all(req.user!.userId) as Array<{ date: string; weight_kg: number }>;
  res.json(rows);
});

weightRouter.post('/', (req: AuthRequest, res: Response) => {
  const { weightKg, date } = req.body as { weightKg?: unknown; date?: unknown };

  if (typeof weightKg !== 'number' || !Number.isFinite(weightKg) || weightKg <= 0 || weightKg > 500) {
    res.status(400).json({ error: 'weightKg must be a positive number (kg)' });
    return;
  }

  const db = getDb();
  const day = (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date))
    ? date
    : new Date().toISOString().slice(0, 10);

  db.prepare(`
    INSERT INTO body_weight_logs (user_id, date, weight_kg)
    VALUES (?, ?, ?)
    ON CONFLICT(user_id, date) DO UPDATE SET weight_kg = excluded.weight_kg
  `).run(req.user!.userId, day, weightKg);

  res.json({ success: true });
});
