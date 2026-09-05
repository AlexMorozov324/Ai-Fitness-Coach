import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { asyncHandler } from '../middleware/asyncHandler';
import { getDb } from '../db/client';
import { UserProfile } from '../types';
import { recalcNutritionTargets } from '../services/aiService';
import { loadProfile, parseWeightKg, recordWeight } from '../util';

export const profileRouter = Router();
profileRouter.use(authMiddleware);

profileRouter.get('/', (req: AuthRequest, res: Response) => {
  const profile = loadProfile(req.user!.userId);
  if (!profile) {
    res.status(404).json({ error: 'Profile not found' });
    return;
  }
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
    profile.fitnessLevel || null,
    profile.medicalIssues || null,
    profile.availableEquipment || null,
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

  // Weight given on the intake form starts the weight log, so the trend chart
  // and the coach both see it from day one.
  const weightKg = parseWeightKg(profile.weight);
  if (weightKg) recordWeight(userId, weightKg);

  // Recalculate nutrition targets whenever profile data changes
  recalcNutritionTargets(userId, profile, 'Profile');

  res.json({ success: true });
}));
