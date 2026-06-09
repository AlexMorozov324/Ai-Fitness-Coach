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
  const { weightKg, date } = req.body as { weightKg: number; date?: string };
  const db = getDb();
  const day = date || new Date().toISOString().slice(0, 10);

  db.prepare(`
    INSERT INTO body_weight_logs (user_id, date, weight_kg)
    VALUES (?, ?, ?)
    ON CONFLICT(user_id, date) DO UPDATE SET weight_kg = excluded.weight_kg
  `).run(req.user!.userId, day, weightKg);

  res.json({ success: true });
});
