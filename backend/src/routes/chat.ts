import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { getDb } from '../db/client';

export const chatHistoryRouter = Router();
chatHistoryRouter.use(authMiddleware);

// Web chat history only — Telegram messages are intentionally excluded
chatHistoryRouter.get('/history', (req: AuthRequest, res: Response) => {
  const db = getDb();
  const rows = db
    .prepare(
      "SELECT role, text FROM chat_messages WHERE user_id = ? AND source = 'web' ORDER BY created_at ASC, id ASC LIMIT 100",
    )
    .all(req.user!.userId) as Array<{ role: string; text: string }>;

  res.json(rows);
});
