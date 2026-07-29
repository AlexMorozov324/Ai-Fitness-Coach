import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { getDb } from '../db/client';

export const checkinsRouter = Router();
checkinsRouter.use(authMiddleware);

checkinsRouter.post('/', (req: AuthRequest, res: Response) => {
  const db = getDb();
  const { sleepQuality, energyLevel, soreness, notes } = req.body;

  const isRating = (v: unknown): v is number =>
    typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5;
  if (!isRating(sleepQuality) || !isRating(energyLevel) || !isRating(soreness)) {
    res.status(400).json({ error: 'sleepQuality, energyLevel and soreness must be integers 1-5' });
    return;
  }

  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD

  db.prepare(`
    INSERT INTO daily_checkins (user_id, date, sleep_quality, energy_level, soreness_level, notes)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, date) DO UPDATE SET
      sleep_quality  = excluded.sleep_quality,
      energy_level   = excluded.energy_level,
      soreness_level = excluded.soreness_level,
      notes          = excluded.notes
  `).run(req.user!.userId, today, sleepQuality, energyLevel, soreness,
    typeof notes === 'string' && notes.trim() ? notes.slice(0, 500) : null);

  res.json({ success: true });
});

checkinsRouter.get('/today', (req: AuthRequest, res: Response) => {
  const db = getDb();
  const today = new Date().toISOString().slice(0, 10);

  const row = db
    .prepare('SELECT * FROM daily_checkins WHERE user_id = ? AND date = ?')
    .get(req.user!.userId, today) as Record<string, unknown> | undefined;

  if (!row) return res.json(null);

  res.json({
    sleepQuality: row.sleep_quality,
    energyLevel: row.energy_level,
    soreness: row.soreness_level,
    notes: row.notes ?? undefined,
    date: row.date,
  });
});
