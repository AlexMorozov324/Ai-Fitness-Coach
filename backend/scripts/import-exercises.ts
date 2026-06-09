/**
 * One-time script to import the free-exercise-db dataset into exercises_kb.
 *
 * Run from the backend/ directory:
 *   npx tsx scripts/import-exercises.ts
 *
 * Fetches ~800 exercises from GitHub (yuhonas/free-exercise-db, MIT license),
 * embeds each with Gemini gemini-embedding-001, and stores the result in SQLite.
 * Already-embedded exercises are skipped so the script is safe to re-run.
 */

import path from 'path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import { initDb, getDb } from '../src/db/client';
import { embedText, invalidateEmbeddingCache } from '../src/services/embeddings';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type ExerciseEntry = {
  id: string;
  name: string;
  category: string;
  equipment: string[];
  muscles: string[];
  muscles_secondary: string[];
  force: string | null;
  mechanic: string | null;
  level: string;
  instructions: string[];
};

async function main() {
  console.log('Initializing DB...');
  initDb();
  const db = getDb();

  console.log('Fetching exercise dataset from GitHub (yuhonas/free-exercise-db)...');
  const res = await fetch(
    'https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/dist/exercises.json',
  );
  if (!res.ok) throw new Error(`Failed to fetch dataset: ${res.status} ${res.statusText}`);

  const exercises = (await res.json()) as ExerciseEntry[];
  console.log(`Loaded ${exercises.length} exercises. Starting embedding (this will take ~7 minutes)...`);

  let inserted = 0;
  let skipped = 0;
  let failed = 0;

  for (const ex of exercises) {
    const existing = db.prepare('SELECT id FROM exercises_kb WHERE exercise_id = ?').get(ex.id);
    if (existing) {
      skipped++;
      continue;
    }

    const toArr = (v: unknown): string[] =>
      Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : [];
    const muscles = [...toArr(ex.muscles), ...toArr(ex.muscles_secondary)].join(', ') || 'N/A';
    const equipment = toArr(ex.equipment).join(', ') || 'Bodyweight';
    const instructions = toArr(ex.instructions).join(' ');

    const chunk = [
      `Exercise: ${ex.name}`,
      `Category: ${ex.category}`,
      `Equipment: ${equipment}`,
      `Primary muscles: ${muscles}`,
      `Level: ${ex.level}`,
      ex.force ? `Force: ${ex.force}` : '',
      ex.mechanic ? `Mechanic: ${ex.mechanic}` : '',
      `Instructions: ${instructions}`,
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const vec = await embedText(chunk);
      const buf = Buffer.from(new Float32Array(vec).buffer);

      db.prepare(`
        INSERT OR IGNORE INTO exercises_kb
          (exercise_id, name, category, equipment, muscles, level, chunk_text, embedding)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(ex.id, ex.name, ex.category, equipment, muscles, ex.level, chunk, buf);

      inserted++;
      if (inserted % 25 === 0) {
        console.log(`  Progress: ${inserted} embedded | ${skipped} skipped | ${failed} failed`);
      }

      // ~2 req/sec — stays within Gemini free-tier limits
      await sleep(500);
    } catch (err) {
      failed++;
      console.error(`  Failed "${ex.name}": ${(err as Error).message}`);
      await sleep(1500);
    }
  }

  invalidateEmbeddingCache();
  console.log(`\nDone! Inserted: ${inserted} | Skipped: ${skipped} | Failed: ${failed}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
