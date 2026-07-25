import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { generateProgram, calculateNutritionTargets } from '../services/aiService';
import { invokeCoachAgent } from '../services/coachAgent';
import { getDb } from '../db/client';

export const aiRouter = Router();
aiRouter.use(authMiddleware);

aiRouter.post('/generate-program', async (req: AuthRequest, res: Response, next) => {
  try {
    const { profile, recentSessions } = req.body;
    const program = await generateProgram(profile, recentSessions || []);
    res.json(program);
  } catch (err) {
    next(err);
  }
});

aiRouter.post('/chat', async (req: AuthRequest, res: Response, next) => {
  try {
    const { message, history, profile, sessions } = req.body;

    if (typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ error: 'message is required' });
      return;
    }
    if (message.length > 4000) {
      res.status(400).json({ error: 'Message too long (max 4000 characters)' });
      return;
    }

    const result = await invokeCoachAgent({
      userId: req.user!.userId,
      message,
      history: Array.isArray(history) ? history : [],
      profile,
      sessions,
    });

    const db = getDb();

    // If the AI called save_workout_program, persist it and recalculate nutrition targets
    if (result.savedProgram) {
      db.prepare(`
        UPDATE profiles SET
          current_program = ?,
          last_analysis_date = datetime('now'),
          updated_at = datetime('now')
        WHERE user_id = ?
      `).run(JSON.stringify(result.savedProgram), req.user!.userId);

      const profileWithNewProgram = profile ? { ...profile, currentProgram: result.savedProgram } : undefined;
      if (profileWithNewProgram) {
        calculateNutritionTargets(profileWithNewProgram).then((targets) => {
          if (!targets) return;
          db.prepare(`UPDATE profiles SET daily_calories = ?, daily_protein_g = ?, daily_carbs_g = ?, daily_fat_g = ? WHERE user_id = ?`)
            .run(targets.calories, targets.proteinG, targets.carbsG, targets.fatG, req.user!.userId);
        }).catch((err) => console.error('[AI Chat] Nutrition recalc failed:', err.message));
      }
    }

    // Persist web chat messages with source = 'web'
    const persistMsg = db.prepare(
      "INSERT INTO chat_messages (user_id, role, text, source) VALUES (?, ?, ?, 'web')",
    );
    persistMsg.run(req.user!.userId, 'user', message);
    persistMsg.run(req.user!.userId, 'model', result.reply);

    res.json({
      reply: result.reply,
      sources: result.sources,
      savedProgram: result.savedProgram ?? null,
    });
  } catch (err) {
    next(err);
  }
});
