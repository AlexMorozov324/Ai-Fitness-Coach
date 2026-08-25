/**
 * Offline pose calibration tool.
 *
 *   npx tsx frontend/scripts/replay.ts <fixture.json>
 *   npx tsx frontend/scripts/replay.ts <fixture.json> --expect 8
 *   npx tsx frontend/scripts/replay.ts <fixture.json> --expect 8 --sweep
 *
 * Plain mode prints what the current thresholds produce. --sweep grid-searches
 * the exercise's own threshold pair plus the smoothing alpha and prints every
 * combination that yields --expect reps.
 */
import { readFileSync } from "node:fs";
import { replayRecording } from "../src/lib/replay";
import { EXERCISE_CONFIG, EXERCISE_ANALYZERS } from "../src/lib/pose";
import type { PoseRecording } from "../src/lib/poseRecording";

const args = process.argv.slice(2);
const file = args[0];
if (!file) {
  console.error("usage: replay.ts <fixture.json> [--expect N] [--sweep]");
  process.exit(1);
}
const expectIdx = args.indexOf("--expect");
const expected = expectIdx >= 0 ? Number(args[expectIdx + 1]) : undefined;
const sweep = args.includes("--sweep");

const rec = JSON.parse(readFileSync(file, "utf8")) as PoseRecording;

const validExercises = Object.keys(EXERCISE_ANALYZERS);
if (!validExercises.includes(rec.exercise)) {
  console.error(
    `unrecognised exercise "${rec.exercise}" — expected one of ${validExercises.join(", ")}`,
  );
  process.exit(1);
}
if (!Array.isArray(rec.frames) || rec.frames.length === 0) {
  console.error("fixture has no frames — rec.frames must be a non-empty array");
  process.exit(1);
}
const durationS = rec.frames.length
  ? (rec.frames[rec.frames.length - 1].t - rec.frames[0].t) / 1000
  : 0;

console.log(`${rec.exercise} · ${rec.frames.length} frames · ${durationS.toFixed(1)}s`);

if (!sweep) {
  const result = replayRecording(rec);
  console.log(`reps: ${result.reps}${expected !== undefined ? ` (expected ${expected})` : ""}`);
  result.repAngles.forEach((r, i) => {
    console.log(`  rep ${i + 1}: ${r.min.toFixed(0)}° … ${r.max.toFixed(0)}°`);
  });
  if (result.faults.length === 0) {
    console.log("faults: none");
  } else {
    for (const f of result.faults) console.log(`  fault @${f.frame}: ${f.msg}`);
  }
  process.exit(expected !== undefined && result.reps !== expected ? 1 : 0);
}

if (expected === undefined) {
  console.error("--sweep needs --expect N (the true rep count you performed)");
  process.exit(1);
}

// The two threshold keys differ per exercise shape (depth/lockout vs peak/rest).
const cfg = EXERCISE_CONFIG[rec.exercise as keyof typeof EXERCISE_CONFIG];
const keys = Object.keys(cfg).filter((k) => k !== "advisoryDepthAngle") as Array<keyof typeof cfg>;
const [keyA, keyB] = keys;
const original = { ...cfg };
const range = (c: number) => [c - 20, c - 15, c - 10, c - 5, c, c + 5, c + 10, c + 15, c + 20];

type Hit = { a: number; b: number; alpha: number; margin: number };
const hits: Hit[] = [];
let errorCount = 0;

for (const a of range(original[keyA] as number)) {
  for (const b of range(original[keyB] as number)) {
    for (const alpha of [1, 0.8, 0.6, 0.4]) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- sweep mutates the config it is calibrating
      (cfg as any)[keyA] = a;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- sweep mutates the config it is calibrating
      (cfg as any)[keyB] = b;
      let reps: number;
      try {
        reps = replayRecording(rec, { alpha }).reps;
      } catch {
        errorCount++;
        continue;
      }
      if (reps === expected) hits.push({ a, b, alpha, margin: Math.abs(b - a) });
    }
  }
}
Object.assign(cfg, original);

if (hits.length === 0) {
  if (errorCount > 0) {
    console.log(
      `no combination produced ${expected} reps — ${errorCount} of the sweep's iterations threw an error, ` +
        `so this may be a bug in the analyzer/replay path rather than the thresholds being wrong. Investigate before retuning.`,
    );
  } else {
    console.log(`no combination produced ${expected} reps — the analyzer logic, not the thresholds, is wrong`);
  }
  process.exit(1);
}

// Widest hysteresis band first: the most jitter-tolerant setting that still counts right.
hits.sort((x, y) => y.margin - x.margin);
console.log(`${hits.length} combinations produced ${expected} reps. Widest bands:`);
console.log(
  "note: the alpha below is ADDITIONAL smoothing stacked on top of the alpha already applied at " +
    "capture time — it is not the absolute value to paste into SMOOTHING_ALPHA.",
);
for (const h of hits.slice(0, 10)) {
  console.log(`  ${String(keyA)}=${h.a}  ${String(keyB)}=${h.b}  alpha=${h.alpha}  band=${h.margin}°`);
}
if (errorCount > 0) {
  console.log(`(${errorCount} sweep iterations threw and were skipped)`);
}
