import type { NormalizedLandmark } from "@mediapipe/tasks-vision";

// The only joints any analyzer reads: shoulders, elbows, wrists, hips, knees, ankles.
// Recording the other 21 landmarks would quadruple fixture size for nothing.
export const RECORDED_JOINTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];

/** One captured frame. `lm` maps joint index → [x, y, visibility], rounded to 4dp. */
export type RecordedFrame = { t: number; lm: Record<number, [number, number, number]> };

export type PoseRecording = {
  exercise: string;
  recordedAt: string;
  frames: RecordedFrame[];
};

const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

export function trimFrame(t: number, pose: NormalizedLandmark[]): RecordedFrame {
  const lm: Record<number, [number, number, number]> = {};
  for (const j of RECORDED_JOINTS) {
    const p = pose[j];
    if (!p) continue;
    lm[j] = [r4(p.x), r4(p.y), r4(p.visibility ?? 0)];
  }
  return { t, lm };
}

/**
 * Rebuild the 33-length array the analyzers index into. Joints that were never
 * recorded come back at visibility 0 so `isVisible()` rejects them, rather than
 * a placeholder position quietly passing a form check.
 */
export function expandFrame(frame: RecordedFrame): NormalizedLandmark[] {
  const pose: NormalizedLandmark[] = [];
  for (let i = 0; i < 33; i++) {
    pose.push({ x: 0, y: 0, z: 0, visibility: 0 } as NormalizedLandmark);
  }
  for (const [key, v] of Object.entries(frame.lm)) {
    pose[Number(key)] = { x: v[0], y: v[1], z: 0, visibility: v[2] } as NormalizedLandmark;
  }
  return pose;
}
