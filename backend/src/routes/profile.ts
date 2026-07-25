import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { asyncHandler } from '../middleware/asyncHandler';
import { getDb } from '../db/client';
import { UserProfile } from '../types';
import { calculateNutritionTargets } from '../services/aiService';
import { getBotUsername } from '../services/telegram';

export const profileRouter = Router();
profileRouter.use(authMiddleware);

profileRouter.get('/', (req: AuthRequest, res: Response) => {
  const db = getDb();
  const userId = req.user!.userId;

  const row = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(userId) as
    | Record<string, unknown>
    | undefined;
  const user = db
    .prepare('SELECT username, display_name, telegram_chat_id FROM users WHERE id = ?')
    .get(userId) as { username: string; display_name: string; telegram_chat_id: string | null } | undefined;

  if (!row || !user) {
    res.status(404).json({ error: 'Profile not found' });
    return;
  }

  const profile: UserProfile & { aiNotes?: string; trainingDays?: string; dailyCalories?: number; dailyProteinG?: number; dailyCarbsG?: number; dailyFatG?: number; programStartDate?: string; telegramLinked?: boolean; telegramBotUsername?: string } = {
    userId: user.username,
    displayName: user.display_name,
    age: (row.age as string) || '',
    height: (row.height as string) || '',
    weight: (row.weight as string) || '',
    fitnessLevel: (row.fitness_level as string) || 'Beginner',
    medicalIssues: (row.medical_issues as string) || '',
    availableEquipment: (row.available_equipment as string) || 'Bodyweight only',
    timeCommitment: (row.time_commitment as string) || '',
    goals: (row.goals as string) || '',
    currentProgram: row.current_program
      ? JSON.parse(row.current_program as string)
      : undefined,
    lastAnalysisDate: (row.last_analysis_date as string) || new Date().toISOString(),
    aiNotes: (row.ai_notes as string) || '',
    trainingDays: (row.training_days as string) || '',
    dailyCalories: (row.daily_calories as number) || undefined,
    dailyProteinG: (row.daily_protein_g as number) || undefined,
    dailyCarbsG: (row.daily_carbs_g as number) || undefined,
    dailyFatG: (row.daily_fat_g as number) || undefined,
    programStartDate: (row.program_start_date as string) || undefined,
    telegramLinked: !!user.telegram_chat_id,
    telegramBotUsername: getBotUsername() ?? undefined,
  };

  res.json(profile);
});

profileRouter.put('/', asyncHandler(async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const userId = req.user!.userId;
  const profile = req.body as UserProfile;

  if (!profile || typeof profile !== 'object') {
    res.status(400).json({ error: 'Invalid profile payload' });
    return;
  }

  db.prepare(`
    UPDATE profiles SET
      age = ?,
      height = ?,
      weight = ?,
      fitness_level = ?,
      medical_issues = ?,
      available_equipment = ?,
      time_commitment = ?,
      goals = ?,
      current_program = ?,
      last_analysis_date = ?,
      training_days = ?,
      updated_at = datetime('now')
    WHERE user_id = ?
  `).run(
    profile.age || null,
    profile.height || null,
    profile.weight || null,
    profile.fitnessLevel || 'Beginner',
    profile.medicalIssues || null,
    profile.availableEquipment || 'Bodyweight only',
    profile.timeCommitment || null,
    profile.goals || '',
    profile.currentProgram ? JSON.stringify(profile.currentProgram) : null,
    profile.lastAnalysisDate || new Date().toISOString(),
    (profile as UserProfile & { trainingDays?: string }).trainingDays || null,
    userId,
  );

  if (profile.displayName) {
    db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(profile.displayName, userId);
  }

  // Recalculate nutrition targets in the background whenever profile data changes
  calculateNutritionTargets(profile).then((targets) => {
    if (!targets) return;
    db.prepare(`
      UPDATE profiles SET daily_calories = ?, daily_protein_g = ?, daily_carbs_g = ?, daily_fat_g = ?
      WHERE user_id = ?
    `).run(targets.calories, targets.proteinG, targets.carbsG, targets.fatG, userId);
  }).catch((err) => console.error('[Profile] Nutrition target calc failed:', err.message));

  res.json({ success: true });
}));
