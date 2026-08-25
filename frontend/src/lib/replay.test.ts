import { describe, it, expect } from 'vitest';
import { replayRecording } from './replay';
import { trimFrame, type PoseRecording } from './poseRecording';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';

function lm(x: number, y: number, visibility = 0.95): NormalizedLandmark {
  return { x, y, z: 0, visibility } as NormalizedLandmark;
}

/** Side-view squat at a given knee angle — same geometry as pose.test.ts's squatPose. */
function squatPose(kneeAngle: number): NormalizedLandmark[] {
  const pose: NormalizedLandmark[] = [];
  for (let i = 0; i < 33; i++) pose.push(lm(0.5, 0.5, 0.9));
  const knee = { x: 0.5, y: 0.75 };
  const ankle = { x: 0.5, y: 0.95 };
  const phi = ((180 - kneeAngle) * Math.PI) / 180;
  const hip = { x: knee.x - 0.2 * Math.sin(phi), y: knee.y - 0.2 * Math.cos(phi) };
  const shoulder = { x: hip.x, y: hip.y - 0.25 };
  const set = (l: number, r: number, x: number, y: number) => {
    pose[l] = lm(x, y, 0.95);
    pose[r] = lm(x + 0.02, y, 0.85);
  };
  set(11, 12, shoulder.x, shoulder.y);
  set(23, 24, hip.x, hip.y);
  set(25, 26, knee.x, knee.y);
  set(27, 28, ankle.x, ankle.y);
  set(15, 16, shoulder.x, shoulder.y + 0.3);
  return pose;
}

/** N clean squat reps: stand → bottom → stand, 8 frames held at each end. */
function syntheticSquats(n: number): PoseRecording {
  const frames = [];
  let t = 0;
  for (let i = 0; i < n; i++) {
    for (const angle of [175, 175, 175, 175, 175, 175, 175, 175, 90, 90, 90, 90, 90, 90, 90, 90]) {
      frames.push(trimFrame((t += 66), squatPose(angle)));
    }
  }
  frames.push(trimFrame((t += 66), squatPose(175)));
  frames.push(trimFrame((t += 66), squatPose(175)));
  frames.push(trimFrame((t += 66), squatPose(175)));
  frames.push(trimFrame((t += 66), squatPose(175)));
  frames.push(trimFrame((t += 66), squatPose(175)));
  frames.push(trimFrame((t += 66), squatPose(175)));
  frames.push(trimFrame((t += 66), squatPose(175)));
  frames.push(trimFrame((t += 66), squatPose(175)));
  return { exercise: 'Squat', recordedAt: '2026-08-25T00:00:00.000Z', frames };
}

describe('replayRecording', () => {
  it('counts the reps in a clean synthetic recording', () => {
    expect(replayRecording(syntheticSquats(5)).reps).toBe(5);
  });

  it('reports one angle range per counted rep', () => {
    const result = replayRecording(syntheticSquats(3));
    expect(result.repAngles).toHaveLength(3);
    expect(result.repAngles[0].min).toBeLessThan(100);
    expect(result.repAngles[0].max).toBeGreaterThan(170);
  });

  it('reports no faults for clean form', () => {
    expect(replayRecording(syntheticSquats(3)).faults).toEqual([]);
  });

  it('throws on an unknown exercise name rather than silently counting zero', () => {
    const rec = { ...syntheticSquats(1), exercise: 'Deadlift' };
    expect(() => replayRecording(rec)).toThrow(/Deadlift/);
  });

  it('heavier smoothing does not change the count on a clean recording', () => {
    expect(replayRecording(syntheticSquats(4), { alpha: 0.4 }).reps).toBe(4);
  });
});
