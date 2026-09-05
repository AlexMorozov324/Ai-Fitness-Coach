import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { asyncHandler } from '../middleware/asyncHandler';
import { generateProgram, recalcNutritionTargets, updateCoachNotes } from '../services/aiService';
import { invokeCoachAgent } from '../services/coachAgent';
import { getDb } from '../db/client';

export const aiRouter = Router();
aiRouter.use(authMiddleware);

/**
 * Chat turns currently being generated, keyed by "<userId>:<turnId>".
 *
 * Cancelling can't rely on the client's fetch abort alone: a proxy between the
 * browser and this process may hold the upstream request open (vite's dev proxy
 * does exactly that), and the agent would keep running and still save the turn.
 * So the client sends an explicit cancel for its turn id, and that is
 * authoritative. Dropping the connection is still honoured as a fallback.
 *
 * In-memory on purpose: an entry only has to outlive one request, and a restart
 * ends every in-flight turn anyway.
 */
const inFlightTurns = new Map<string, AbortController>();

const turnKey = (userId: number, turnId: string) => `${userId}:${turnId}`;

aiRouter.post('/generate-program', asyncHandler(async (req: AuthRequest, res: Response) => {
  const { profile, recentSessions } = req.body;
  if (!profile || typeof profile !== 'object') {
    res.status(400).json({ error: 'profile is required' });
    return;
  }
  res.json(await generateProgram(profile, Array.isArray(recentSessions) ? recentSessions : []));
}));

aiRouter.post('/chat', asyncHandler(async (req: AuthRequest, res: Response) => {
  const { message, history, profile, sessions } = req.body;
  const userId = req.user!.userId;

  if (typeof message !== 'string' || !message.trim()) {
    res.status(400).json({ error: 'message is required' });
    return;
  }
  if (message.length > 4000) {
    res.status(400).json({ error: 'Message too long (max 4000 characters)' });
    return;
  }

  // Stop button / closed tab -> abort the agent, so an unwanted reply stops
  // costing tokens instead of running to completion for nobody. `close` fires
  // on a normal finish too, hence the writableEnded guard.
  const cancel = new AbortController();
  res.on('close', () => { if (!res.writableEnded) cancel.abort(); });

  const { turnId } = req.body as { turnId?: unknown };
  const key = typeof turnId === 'string' && turnId ? turnKey(userId, turnId) : null;
  if (key) inFlightTurns.set(key, cancel);

  let result;
  try {
    result = await invokeCoachAgent({
      userId,
      message,
      history: Array.isArray(history) ? history : [],
      profile,
      sessions,
      signal: cancel.signal,
    });
  } catch (err) {
    // Cancelled: return without persisting anything, so the turn leaves no
    // trace and the agent has no memory of it next time. Note this is not a
    // rollback — a write tool that already ran (a logged meal, a saved
    // program) has committed and stays.
    if (cancel.signal.aborted) {
      console.log(`[AI Chat] request cancelled by user ${userId} — turn dropped`);
      return;
    }
    throw err;
  } finally {
    if (key) inFlightTurns.delete(key);
  }

  const db = getDb();

  // The agent only stages a program — persisting it is this route's job.
  if (result.savedProgram) {
    db.prepare(`
      UPDATE profiles SET
        current_program = ?,
        last_analysis_date = datetime('now'),
        updated_at = datetime('now')
      WHERE user_id = ?
    `).run(JSON.stringify(result.savedProgram), userId);

    if (profile) {
      recalcNutritionTargets(userId, { ...profile, currentProgram: result.savedProgram }, 'AI Chat');
    }
  }

  const persistMessage = db.prepare('INSERT INTO chat_messages (user_id, role, text) VALUES (?, ?, ?)');
  persistMessage.run(userId, 'user', message);
  persistMessage.run(userId, 'model', result.reply);

  // Remember anything durable the user just said (injuries, preferences, goals)
  // outside the transcript, so it survives both the 12-turn window and a cleared
  // chat. Background — the reply does not wait for it.
  updateCoachNotes(userId, message, result.reply);

  res.json({ reply: result.reply, savedProgram: result.savedProgram ?? null });
}));

/**
 * Stops a chat turn that is still generating. The turn is dropped entirely —
 * no reply, and nothing written to the conversation, so the coach has no memory
 * of it. Already-committed tool writes (a logged meal, a saved program) stay:
 * this cancels the request, it is not a transaction rollback.
 */
aiRouter.post('/chat/cancel', (req: AuthRequest, res: Response) => {
  const { turnId } = req.body as { turnId?: unknown };
  if (typeof turnId !== 'string' || !turnId) {
    res.status(400).json({ error: 'turnId is required' });
    return;
  }

  // Keyed by user, so one account can never cancel another's turn.
  const controller = inFlightTurns.get(turnKey(req.user!.userId, turnId));
  controller?.abort();
  res.json({ cancelled: !!controller });
});
