import { describe, it, expect } from 'vitest';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import { RECORDED_JOINTS, trimFrame, expandFrame } from './poseRecording';

function fullPose(): NormalizedLandmark[] {
  const pose: NormalizedLandmark[] = [];
  for (let i = 0; i < 33; i++) {
    pose.push({ x: i / 100, y: 1 - i / 100, z: 0, visibility: 0.9 } as NormalizedLandmark);
  }
  return pose;
}

describe('poseRecording', () => {
  it('records exactly the 12 analyzer joints', () => {
    const frame = trimFrame(123, fullPose());
    expect(Object.keys(frame.lm).map(Number).sort((a, b) => a - b)).toEqual(
      [...RECORDED_JOINTS].sort((a, b) => a - b),
    );
  });

  it('preserves the timestamp', () => {
    expect(trimFrame(456, fullPose()).t).toBe(456);
  });

  it('round-trips x/y/visibility for recorded joints', () => {
    const original = fullPose();
    const back = expandFrame(trimFrame(0, original));
    for (const j of RECORDED_JOINTS) {
      expect(back[j].x).toBeCloseTo(original[j].x, 4);
      expect(back[j].y).toBeCloseTo(original[j].y, 4);
      expect(back[j].visibility).toBeCloseTo(0.9, 4);
    }
  });

  it('expands to a full 33-length array', () => {
    expect(expandFrame(trimFrame(0, fullPose()))).toHaveLength(33);
  });

  it('marks unrecorded joints invisible so isVisible() rejects them', () => {
    const back = expandFrame(trimFrame(0, fullPose()));
    expect(back[0].visibility).toBe(0); // nose — never recorded
  });

  it('rounds to 4 decimals to keep fixtures small', () => {
    const pose = fullPose();
    pose[23] = { x: 0.123456789, y: 0.987654321, z: 0, visibility: 0.5 } as NormalizedLandmark;
    expect(trimFrame(0, pose).lm[23][0]).toBe(0.1235);
  });
});
