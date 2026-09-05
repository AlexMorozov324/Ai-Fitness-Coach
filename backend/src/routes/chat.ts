import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { getDb } from '../db/client';

export const chatHistoryRouter = Router();
chatHistoryRouter.use(authMiddleware);

chatHistoryRouter.get('/history', (req: AuthRequest, res: Response) => {
  const rows = getDb()
    .prepare('SELECT role, text FROM chat_messages WHERE user_id = ? ORDER BY created_at ASC, id ASC LIMIT 100')
    .all(req.user!.userId) as Array<{ role: string; text: string }>;

  res.json(rows);
});

// DELETE /api/chat/history — wipes this user's conversation for good.
// Screen-only clearing was tried first and read as a bug: the messages came
// straight back on the next visit, because they were still on the server.
chatHistoryRouter.delete('/history', (req: AuthRequest, res: Response) => {
  const result = getDb()
    .prepare('DELETE FROM chat_messages WHERE user_id = ?')
    .run(req.user!.userId);

  res.json({ deleted: result.changes });
});
