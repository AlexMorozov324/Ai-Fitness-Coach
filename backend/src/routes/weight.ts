import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { getDb } from '../db/client';
import { recordWeight, today } from '../util';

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

  const day = (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) ? date : today();
  recordWeight(req.user!.userId, weightKg, day);

  res.json({ success: true });
});
