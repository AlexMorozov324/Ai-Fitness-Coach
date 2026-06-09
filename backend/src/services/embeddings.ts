import { getDb } from '../db/client';

const EMBED_MODEL = 'gemini-embedding-001';

export async function embedText(text: string): Promise<number[]> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('GEMINI_API_KEY not set');

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${EMBED_MODEL}:embedContent?key=${key}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: { parts: [{ text }] } }),
    },
  );
  const data = (await res.json()) as {
    embedding?: { values: number[] };
    error?: { message: string };
  };
  if (data.error) throw new Error(`Gemini embedding error: ${data.error.message}`);
  return data.embedding!.values;
}

function cosineSim(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) + 1e-10);
}

type CacheEntry = { name: string; chunk_text: string; vec: number[] };
let _cache: CacheEntry[] | null = null;

function loadCache(): CacheEntry[] {
  if (_cache) return _cache;
  const db = getDb();
  const rows = db
    .prepare('SELECT name, chunk_text, embedding FROM exercises_kb')
    .all() as Array<{ name: string; chunk_text: string; embedding: Buffer }>;
  _cache = rows.map((r) => ({
    name: r.name,
    chunk_text: r.chunk_text,
    vec: Array.from(
      new Float32Array(r.embedding.buffer, r.embedding.byteOffset, r.embedding.byteLength / 4),
    ),
  }));
  return _cache;
}

export function invalidateEmbeddingCache(): void {
  _cache = null;
}

export async function searchExercises(
  query: string,
  topK = 3,
  minScore = 0.5,
): Promise<Array<{ name: string; chunk_text: string; score: number }>> {
  const exercises = loadCache();
  if (exercises.length === 0) return [];

  const queryVec = await embedText(query);
  const scored = exercises
    .map((e) => ({ name: e.name, chunk_text: e.chunk_text, score: cosineSim(queryVec, e.vec) }))
    .filter((e) => e.score >= minScore);
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}
