import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { getDb } from '../db/client';
import { WorkoutProgram } from '../types';
import { TRACKABLE_EXERCISES } from '../services/exercises';
import { recalcNutritionTargets } from '../services/aiService';
import { loadProfile } from '../util';

export const programsRouter = Router();
programsRouter.use(authMiddleware);

/**
 * Validates a client-supplied program. Exercise names must be camera-trackable
 * or LiveSession has no analyzer to run and the set silently never counts —
 * the same guardrail the AI output goes through in aiService.generateProgram.
 * Returns an error message, or null when the payload is good.
 */
function validateProgramPayload(name: unknown, program: unknown): string | null {
  if (typeof name !== 'string' || !name.trim()) return 'name is required';
  if (name.length > 100) return 'name too long (max 100 characters)';

  if (!program || typeof program !== 'object') return 'program is required';
  const { workoutName, warmup, exercises } = program as Partial<WorkoutProgram>;

  if (typeof workoutName !== 'string' || !workoutName.trim()) return 'program.workoutName is required';
  if (warmup !== undefined && (!Array.isArray(warmup) || warmup.some((w) => typeof w !== 'string'))) {
    return 'program.warmup must be an array of strings';
  }
  if (!Array.isArray(exercises) || exercises.length === 0) {
    return 'program.exercises must be a non-empty array';
  }
  if (exercises.length > 20) return 'program.exercises must have at most 20 entries';

  for (const exercise of exercises) {
    if (!exercise || typeof exercise !== 'object') return 'each exercise must be an object';
    if (!TRACKABLE_EXERCISES.has(exercise.name)) {
      return `unknown exercise "${exercise.name}" — must be one of ${[...TRACKABLE_EXERCISES].join(', ')}`;
    }
    if (!Number.isInteger(exercise.sets) || exercise.sets < 1 || exercise.sets > 10) {
      return `${exercise.name}: sets must be an integer 1-10`;
    }
    if (!Number.isInteger(exercise.reps) || exercise.reps < 1 || exercise.reps > 100) {
      return `${exercise.name}: reps must be an integer 1-100`;
    }
    if (!Number.isInteger(exercise.restSeconds) || exercise.restSeconds < 0 || exercise.restSeconds > 600) {
      return `${exercise.name}: restSeconds must be an integer 0-600`;
    }
    if (exercise.coachNotes !== undefined && typeof exercise.coachNotes !== 'string') {
      return `${exercise.name}: coachNotes must be a string`;
    }
  }
  return null;
}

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
  const error = validateProgramPayload(name, program);
  if (error) { res.status(400).json({ error }); return; }

  const result = getDb().prepare(`
    INSERT INTO saved_programs (user_id, name, program)
    VALUES (?, ?, ?)
  `).run(req.user!.userId, name, JSON.stringify(program));
  res.json({ id: result.lastInsertRowid });
});

// PUT /api/programs/:id  — update a saved program
programsRouter.put('/:id', (req: AuthRequest, res: Response) => {
  const { name, program } = req.body as { name: string; program: WorkoutProgram };
  const error = validateProgramPayload(name, program);
  if (error) { res.status(400).json({ error }); return; }

  getDb().prepare(`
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
  const profile = loadProfile(userId);
  if (profile) {
    recalcNutritionTargets(
      userId,
      { ...profile, currentProgram: JSON.parse(row.program) as WorkoutProgram },
      'Programs',
    );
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
