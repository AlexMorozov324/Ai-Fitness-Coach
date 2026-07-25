import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { getDb } from '../db/client';
import { WorkoutProgram, UserProfile } from '../types';
import { calculateNutritionTargets } from '../services/aiService';

export const programsRouter = Router();
programsRouter.use(authMiddleware);

// GET /api/programs  — list all saved programs
programsRouter.get('/', (req: AuthRequest, res: Response) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT id, name, program, is_active, created_at, updated_at FROM saved_programs WHERE user_id = ? ORDER BY updated_at DESC')
    .all(req.user!.userId) as Array<{ id: number; name: string; program: string; is_active: number; created_at: string; updated_at: string }>;

  res.json(rows.map((r) => ({
    id: r.id,
    name: r.name,
    program: JSON.parse(r.program) as WorkoutProgram,
    isActive: r.is_active === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  })));
});

// POST /api/programs  — save a new program to library
programsRouter.post('/', (req: AuthRequest, res: Response) => {
  const { name, program } = req.body as { name: string; program: WorkoutProgram };
  const db = getDb();
  const result = db.prepare(`
    INSERT INTO saved_programs (user_id, name, program)
    VALUES (?, ?, ?)
  `).run(req.user!.userId, name, JSON.stringify(program));
  res.json({ id: result.lastInsertRowid });
});

// PUT /api/programs/:id  — update a saved program
programsRouter.put('/:id', (req: AuthRequest, res: Response) => {
  const { name, program } = req.body as { name: string; program: WorkoutProgram };
  const db = getDb();
  db.prepare(`
    UPDATE saved_programs SET name = ?, program = ?, updated_at = datetime('now')
    WHERE id = ? AND user_id = ?
  `).run(name, JSON.stringify(program), Number(req.params.id), req.user!.userId);
  res.json({ success: true });
});

// POST /api/programs/:id/activate  — set as active program
programsRouter.post('/:id/activate', (req: AuthRequest, res: Response) => {
  const db = getDb();
  const userId = req.user!.userId;
  const programId = Number(req.params.id);

  const row = db.prepare('SELECT program FROM saved_programs WHERE id = ? AND user_id = ?')
    .get(programId, userId) as { program: string } | undefined;

  if (!row) { res.status(404).json({ error: 'Program not found' }); return; }

  // Deactivate all, activate selected
  db.prepare('UPDATE saved_programs SET is_active = 0 WHERE user_id = ?').run(userId);
  db.prepare('UPDATE saved_programs SET is_active = 1 WHERE id = ?').run(programId);

  // Sync to active profile program
  db.prepare(`UPDATE profiles SET current_program = ?, program_start_date = date('now'), last_analysis_date = datetime('now'), updated_at = datetime('now') WHERE user_id = ?`)
    .run(row.program, userId);

  // Recalculate nutrition targets for the new program
  const profileRow = db.prepare(`
    SELECT u.display_name, p.age, p.height, p.weight, p.fitness_level, p.goals, p.available_equipment,
           p.time_commitment, p.medical_issues, p.training_days
    FROM profiles p JOIN users u ON u.id = p.user_id
    WHERE p.user_id = ?
  `).get(userId) as Record<string, string> | undefined;

  if (profileRow) {
    const profile: Partial<UserProfile> = {
      displayName: profileRow.display_name,
      age: profileRow.age,
      height: profileRow.height,
      weight: profileRow.weight,
      fitnessLevel: profileRow.fitness_level,
      goals: profileRow.goals,
      availableEquipment: profileRow.available_equipment,
      timeCommitment: profileRow.time_commitment,
      medicalIssues: profileRow.medical_issues,
      currentProgram: JSON.parse(row.program) as WorkoutProgram,
    };
    calculateNutritionTargets(profile as UserProfile).then((targets) => {
      if (!targets) return;
      db.prepare(`UPDATE profiles SET daily_calories = ?, daily_protein_g = ?, daily_carbs_g = ?, daily_fat_g = ? WHERE user_id = ?`)
        .run(targets.calories, targets.proteinG, targets.carbsG, targets.fatG, userId);
    }).catch((err) => console.error('[Programs] Nutrition target calc failed:', err.message));
  }

  res.json({ success: true, program: JSON.parse(row.program) });
});

// DELETE /api/programs/:id
programsRouter.delete('/:id', (req: AuthRequest, res: Response) => {
  const db = getDb();
  db.prepare('DELETE FROM saved_programs WHERE id = ? AND user_id = ?')
    .run(Number(req.params.id), req.user!.userId);
  res.json({ success: true });
});
