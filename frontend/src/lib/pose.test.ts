import { describe, it, expect } from 'vitest';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import {
  analyzeSquat,
  analyzePushUp,
  analyzeShoulderPress,
  analyzeBicepCurl,
  analyzeLateralRaise,
  analyzeTricepDip,
  analyzeLunge,
  createExerciseState,
  EXERCISE_CONFIG,
  smoothLandmarks,
  SMOOTHING_ALPHA,
  type ExerciseState,
} from './pose';

// ─── Synthetic pose helpers ──────────────────────────────────────────────────
// MediaPipe gives 33 landmarks in normalized [0,1] coords, y increasing
// DOWNWARD. We only need the indices the analyzers read:
//   11/12 shoulders · 13/14 elbows · 15/16 wrists · 23/24 hips ·
//   25/26 knees · 27/28 ankles
// Left-side joints get slightly higher visibility so `useLeft` is stable.

function lm(x: number, y: number, visibility = 0.95): NormalizedLandmark {
  return { x, y, z: 0, visibility } as NormalizedLandmark;
}

function basePose(): NormalizedLandmark[] {
  const pose: NormalizedLandmark[] = [];
  for (let i = 0; i < 33; i++) pose.push(lm(0.5, 0.5, 0.9));
  return pose;
}

/** Mirrors a left-side joint to the right index with slightly lower visibility. */
function setPair(pose: NormalizedLandmark[], left: number, right: number, x: number, y: number) {
  pose[left] = lm(x, y, 0.95);
  pose[right] = lm(x + 0.02, y, 0.85);
}

/**
 * Side-view squat at a given knee angle (degrees, 180 = standing).
 * Shin stays vertical; the hip swings back as the knee bends. The back
 * (shoulder→hip) stays vertical unless `chestCollapse` pitches the shoulder
 * far forward of the hip — which should trip the back-lean form fault.
 */
function squatPose(kneeAngle: number, opts: { chestCollapse?: boolean; hipVisibility?: number } = {}): NormalizedLandmark[] {
  const pose = basePose();
  const knee = { x: 0.5, y: 0.75 };
  const ankle = { x: 0.5, y: 0.95 };
  const phi = ((180 - kneeAngle) * Math.PI) / 180; // deviation from straight
  const hip = { x: knee.x - 0.2 * Math.sin(phi), y: knee.y - 0.2 * Math.cos(phi) };
  const shoulder = { x: opts.chestCollapse ? hip.x - 0.22 : hip.x, y: hip.y - 0.25 };

  setPair(pose, 11, 12, shoulder.x, shoulder.y);
  setPair(pose, 23, 24, hip.x, hip.y);
  setPair(pose, 25, 26, knee.x, knee.y);
  setPair(pose, 27, 28, ankle.x, ankle.y);
  if (opts.hipVisibility !== undefined) {
    pose[23] = lm(hip.x, hip.y, opts.hipVisibility);
    pose[24] = lm(hip.x + 0.02, hip.y, opts.hipVisibility - 0.05);
  }
  // Keep wrists below shoulders so nothing looks like a "hands up" gesture.
  setPair(pose, 15, 16, shoulder.x, shoulder.y + 0.3);
  return pose;
}

/** Side-view push-up at a given elbow angle (180 = plank top). */
function pushUpPose(elbowAngle: number, opts: { hipSag?: boolean } = {}): NormalizedLandmark[] {
  const pose = basePose();
  const shoulder = { x: 0.3, y: 0.6 };
  const hip = { x: 0.6, y: opts.hipSag ? 0.75 : 0.62 }; // sagging hips break the shoulder-hip-knee line
  const knee = { x: 0.85, y: 0.64 };
  const elbow = { x: 0.3, y: 0.75 };
  // elbow→shoulder points up; rotate elbow→wrist by (180 - angle) from straight-down
  const phi = ((180 - elbowAngle) * Math.PI) / 180;
  const wrist = { x: elbow.x + 0.15 * Math.sin(phi), y: elbow.y + 0.15 * Math.cos(phi) };

  setPair(pose, 11, 12, shoulder.x, shoulder.y);
  setPair(pose, 13, 14, elbow.x, elbow.y);
  setPair(pose, 15, 16, wrist.x, wrist.y);
  setPair(pose, 23, 24, hip.x, hip.y);
  setPair(pose, 25, 26, knee.x, knee.y);
  return pose;
}

/**
 * Front-view shoulder press, built from explicit anatomical positions.
 * Racked: elbow bent, wrist just below shoulder height (elbow ≈ 27°).
 * Lockout: arm fully straight — either overhead (real press) or pointing
 * DOWN (an extension that must NOT count as a press).
 */
function pressPose(position: 'racked' | 'lockout-overhead' | 'lockout-low'): NormalizedLandmark[] {
  const pose = basePose();
  const shoulder = { x: 0.5, y: 0.4 };
  const hip = { x: 0.5, y: 0.7 };
  let elbow: { x: number; y: number };
  let wrist: { x: number; y: number };
  if (position === 'racked') {
    elbow = { x: 0.56, y: 0.52 };
    wrist = { x: 0.56, y: 0.45 }; // below shoulder — not overhead yet
  } else if (position === 'lockout-overhead') {
    elbow = { x: 0.5, y: 0.25 };
    wrist = { x: 0.5, y: 0.1 }; // straight arm, wrist well above shoulder
  } else {
    elbow = { x: 0.5, y: 0.55 };
    wrist = { x: 0.5, y: 0.7 }; // straight arm pointing down
  }

  setPair(pose, 11, 12, shoulder.x, shoulder.y);
  setPair(pose, 13, 14, elbow.x, elbow.y);
  setPair(pose, 15, 16, wrist.x, wrist.y);
  setPair(pose, 23, 24, hip.x, hip.y);
  return pose;
}

/** Left arm locked out overhead, right arm still racked at the shoulder. */
function oneArmPressPose(): NormalizedLandmark[] {
  const pose = pressPose('racked');
  pose[13] = lm(0.5, 0.25);   // left elbow, straightened
  pose[15] = lm(0.5, 0.1);    // left wrist, overhead
  return pose;
}

/**
 * Front-view bicep curl at a given elbow angle (180 = extended). `swing` pitches the
 * whole arm forward about the shoulder — the elbow angle is identical, only the upper
 * arm has left its resting line, which is exactly the cheat the drift gate looks for.
 */
function curlPose(elbowAngle: number, opts: { swing?: number } = {}): NormalizedLandmark[] {
  const pose = basePose();
  const shoulder = { x: 0.45, y: 0.3 };
  const hip = { x: 0.45, y: 0.65 };
  const swing = ((opts.swing ?? 0) * Math.PI) / 180;
  const elbow = { x: shoulder.x + 0.2 * Math.sin(swing), y: shoulder.y + 0.2 * Math.cos(swing) };
  // elbow→shoulder points back up the swing line. Rotate elbow→wrist from straight-down by phi.
  const phi = ((180 - elbowAngle) * Math.PI) / 180 + swing;
  const wrist = { x: elbow.x + 0.18 * Math.sin(phi), y: elbow.y + 0.18 * Math.cos(phi) };

  setPair(pose, 11, 12, shoulder.x, shoulder.y);
  setPair(pose, 13, 14, elbow.x, elbow.y);
  setPair(pose, 15, 16, wrist.x, wrist.y);
  setPair(pose, 23, 24, hip.x, hip.y);
  return pose;
}

/**
 * A curl seen from the FRONT: left and right sit at different x, so shoulder width
 * over torso length clears the front-view gate and the hand/elbow alignment check is
 * live (the other curl poses stack both sides on one x, which reads as a side view).
 * `handOffsetX` slides each hand off its own elbow's vertical line — upper arm is 0.20
 * here, so an offset of 0.10 is a ratio of 0.50 and 0.03 is 0.15.
 */
function frontCurlPose(
  position: 'extended' | 'curled',
  opts: { handOffsetX?: number; leftOnly?: boolean } = {},
): NormalizedLandmark[] {
  const pose = basePose();
  const dy = position === 'extended' ? 0.18 : -0.16;
  [
    { s: 11, e: 13, w: 15, x: 0.4, hip: 23, hipX: 0.42 },
    { s: 12, e: 14, w: 16, x: 0.6, hip: 24, hipX: 0.58 },
  ].forEach((arm, i) => {
    const offset = i === 0 || !opts.leftOnly ? (opts.handOffsetX ?? 0) : 0;
    pose[arm.s] = lm(arm.x, 0.3);
    pose[arm.e] = lm(arm.x, 0.5);
    pose[arm.w] = lm(arm.x + offset, 0.5 + dy);
    pose[arm.hip] = lm(arm.hipX, 0.65);
  });
  return pose;
}

/** Left arm curled, right arm still hanging extended. */
function oneArmCurlPose(): NormalizedLandmark[] {
  const curled = curlPose(40);
  const extended = curlPose(170);
  const pose = [...extended];
  for (const i of [11, 13, 15, 23]) pose[i] = curled[i];
  return pose;
}

/** Drops the right arm below the visibility floor — a side-on camera. */
function hideRight(pose: NormalizedLandmark[]): NormalizedLandmark[] {
  const p = [...pose];
  for (const i of [12, 14, 16]) p[i] = lm(p[i].x, p[i].y, 0.1);
  return p;
}

/** Front-view lateral raise at a given abduction angle (0 = arm at side). */
function raisePose(raiseAngle: number): NormalizedLandmark[] {
  const pose = basePose();
  const shoulder = { x: 0.5, y: 0.35 };
  const hip = { x: 0.5, y: 0.6 };
  // shoulder→hip = (0, 0.25) (down). Rotate shoulder→elbow away from "down".
  const phi = (raiseAngle * Math.PI) / 180;
  const elbow = { x: shoulder.x + 0.15 * Math.sin(phi), y: shoulder.y + 0.15 * Math.cos(phi) };
  const wrist = { x: elbow.x + 0.1 * Math.sin(phi), y: elbow.y + 0.1 * Math.cos(phi) };

  setPair(pose, 11, 12, shoulder.x, shoulder.y);
  setPair(pose, 13, 14, elbow.x, elbow.y);
  setPair(pose, 15, 16, wrist.x, wrist.y);
  setPair(pose, 23, 24, hip.x, hip.y);
  return pose;
}

/** Left arm raised to shoulder height, right arm still at the side. */
function oneArmRaisePose(): NormalizedLandmark[] {
  const raised = raisePose(85);
  const down = raisePose(10);
  const pose = [...down];
  for (const i of [11, 13, 15, 23]) pose[i] = raised[i];
  return pose;
}

/**
 * Side-view tricep dip at a given elbow angle. Wrist stays below shoulder.
 *
 * The body sinks as the elbows bend — the whole pose translates down, which leaves
 * every angle identical and gives the hips the travel a real dip has (torso is 0.25
 * here, so a bottom at 85° descends 0.084, a ratio of 0.34 — mid-range for the real
 * recordings). `bodyStill` holds the body up instead: arms bending on their own, which
 * is the cheat the descent rule exists to catch.
 */
function dipPose(
  elbowAngle: number,
  opts: { wristAboveShoulder?: boolean; bodyStill?: boolean } = {},
): NormalizedLandmark[] {
  const pose = basePose();
  const drop = opts.bodyStill ? 0 : ((180 - elbowAngle) / 90) * 0.08;
  const shoulder = { x: 0.5, y: 0.4 + drop };
  const hip = { x: 0.5, y: 0.65 + drop };
  const elbow = { x: 0.5, y: 0.55 + drop };
  const phi = ((180 - elbowAngle) * Math.PI) / 180;
  const wrist = opts.wristAboveShoulder
    ? { x: 0.5, y: 0.3 }
    : { x: elbow.x + 0.14 * Math.sin(phi), y: elbow.y + 0.14 * Math.cos(phi) };

  setPair(pose, 11, 12, shoulder.x, shoulder.y);
  setPair(pose, 13, 14, elbow.x, elbow.y);
  setPair(pose, 15, 16, wrist.x, wrist.y);
  setPair(pose, 23, 24, hip.x, hip.y);
  return pose;
}

/**
 * Side-view lunge at a given knee angle (180 = standing tall). Shin stays
 * vertical; the hip rises as the knee straightens — same construction as the
 * squat. `lean` pitches the shoulder ahead of the hip so the shoulder→hip→knee
 * torso angle drops below the lean gate (55°) and trips the form fault, while
 * still passing the coarse "torso upright" gate.
 */
function lungePose(kneeAngle: number, opts: { lean?: boolean; kneeVisibility?: number } = {}): NormalizedLandmark[] {
  const pose = basePose();
  const knee = { x: 0.5, y: 0.75 };
  const ankle = { x: 0.5, y: 0.95 };
  const phi = ((180 - kneeAngle) * Math.PI) / 180;
  const hip = { x: knee.x - 0.2 * Math.sin(phi), y: knee.y - 0.2 * Math.cos(phi) };
  const shoulder = opts.lean
    ? { x: hip.x + 0.22, y: hip.y - 0.08 } // pitched forward past the lean gate
    : { x: hip.x, y: hip.y - 0.25 };        // stacked over the hip — upright

  setPair(pose, 11, 12, shoulder.x, shoulder.y);
  setPair(pose, 23, 24, hip.x, hip.y);
  setPair(pose, 25, 26, knee.x, knee.y);
  setPair(pose, 27, 28, ankle.x, ankle.y);
  if (opts.kneeVisibility !== undefined) {
    pose[25] = lm(knee.x, knee.y, opts.kneeVisibility);
    pose[26] = lm(knee.x + 0.02, knee.y, opts.kneeVisibility - 0.05);
  }
  // Wrists parked low so nothing resembles a hands-up gesture.
  setPair(pose, 15, 16, shoulder.x, shoulder.y + 0.3);
  return pose;
}

/**
 * Front (left) and back (right) knees at DIFFERENT angles. `lungePose` mirrors both
 * sides through `setPair`, so it cannot express the split that caused the double-count:
 * back knee straightening while the front knee is still deep in the lunge.
 * Visibilities mirror the real recording — back leg 0.98, front leg 0.65 — because the
 * bug only appears when the BACK leg is the better-tracked one. With the front leg
 * better tracked the old code happened to watch the front knee and looked correct.
 */
function splitLungePose(frontAngle: number, backAngle: number): NormalizedLandmark[] {
  const pose = lungePose(frontAngle);
  // Both hips stay where lungePose put them — they are 2cm apart on a real body, and
  // moving one to build the back leg pitches the torso enough to trip the lean gate,
  // which would make these tests pass for entirely the wrong reason.
  const hip = pose[24];
  const knee = { x: 0.52, y: 0.75 };
  // Hip and knee are fixed, so the back ankle swings to set the knee angle. Of the two
  // solutions take the one with the foot lower on screen — the other points the shin up.
  const hipDir = Math.atan2(hip.y - knee.y, hip.x - knee.x);
  const rad = (backAngle * Math.PI) / 180;
  const candidates = [hipDir + rad, hipDir - rad].map((a) => ({
    x: knee.x + 0.2 * Math.cos(a),
    y: knee.y + 0.2 * Math.sin(a),
  }));
  const ankle = candidates[0].y >= candidates[1].y ? candidates[0] : candidates[1];

  pose[26] = lm(knee.x, knee.y, 0.98);
  pose[28] = lm(ankle.x, ankle.y, 0.98);
  pose[25] = lm(pose[25].x, pose[25].y, 0.65);  // front knee, occluded behind the body
  return pose;
}

/** Feeds the same frame to an analyzer N times (debounce needs ≥2 frames). */
function feed(
  analyze: (p: NormalizedLandmark[], s: ExerciseState) => ReturnType<typeof analyzeSquat>,
  state: ExerciseState,
  pose: NormalizedLandmark[],
  frames: number,
) {
  let out = analyze(pose, state);
  for (let i = 1; i < frames; i++) out = analyze(pose, state);
  return out;
}

/**
 * Same, but returns EVERY frame's output. Coaching/rejection messages fire only
 * on the single frame where the phase transition happens, so assertions about
 * them must scan all frames rather than look at the last one.
 */
function feedAll(
  analyze: (p: NormalizedLandmark[], s: ExerciseState) => ReturnType<typeof analyzeSquat>,
  state: ExerciseState,
  pose: NormalizedLandmark[],
  frames: number,
) {
  const outputs = [];
  for (let i = 0; i < frames; i++) outputs.push(analyze(pose, state));
  return outputs;
}

// ─── Squat ───────────────────────────────────────────────────────────────────

describe('analyzeSquat', () => {
  it('counts one rep for a full down-up cycle and does not double-count', () => {
    const state = createExerciseState();
    feed(analyzeSquat, state, squatPose(178), 3);           // standing
    feed(analyzeSquat, state, squatPose(95), 4);            // deep squat (below advisory depth)
    const out = feed(analyzeSquat, state, squatPose(175), 4); // stand back up

    expect(out.reps).toBe(1);
    expect(out.phase).toBe('up');
    expect(out.detectedError).toBe('');

    // Staying stood up must not add reps.
    const later = feed(analyzeSquat, state, squatPose(178), 10);
    expect(later.reps).toBe(1);
  });

  it('counts consecutive reps', () => {
    const state = createExerciseState();
    feed(analyzeSquat, state, squatPose(178), 3);
    for (let rep = 0; rep < 3; rep++) {
      feed(analyzeSquat, state, squatPose(95), 4);
      feed(analyzeSquat, state, squatPose(175), 4);
    }
    expect(state.reps).toBe(3);
  });

  it('ignores a single-frame jitter spike below the depth threshold (debounce)', () => {
    const state = createExerciseState();
    feed(analyzeSquat, state, squatPose(178), 3);
    analyzeSquat(squatPose(120), state);                    // 1 noisy frame only
    const out = feed(analyzeSquat, state, squatPose(178), 3);

    expect(out.phase).toBe('up');
    expect(out.reps).toBe(0);
  });

  it('gives advisory depth coaching when the rep counts but stays shallow', () => {
    const state = createExerciseState();
    feed(analyzeSquat, state, squatPose(178), 3);
    feed(analyzeSquat, state, squatPose(120), 4);           // deep enough to count, above advisory 100°
    const outputs = feedAll(analyzeSquat, state, squatPose(175), 4);

    expect(state.reps).toBe(1);                             // still counts (two-tier logic)
    expect(outputs.some((o) => /deeper/i.test(o.feedback))).toBe(true);
  });

  it('rejects a rep when the chest collapses forward (latched form fault)', () => {
    const state = createExerciseState();
    feed(analyzeSquat, state, squatPose(178), 3);
    feed(analyzeSquat, state, squatPose(110), 3);           // enter down phase cleanly
    feed(analyzeSquat, state, squatPose(110, { chestCollapse: true }), 3); // fault held ≥2 frames
    const outputs = feedAll(analyzeSquat, state, squatPose(175), 4);

    expect(state.reps).toBe(0);
    expect(outputs.some((o) => /didn't count/i.test(o.detectedError))).toBe(true);

    // The fault must not poison the NEXT rep.
    feed(analyzeSquat, state, squatPose(95), 4);
    const next = feed(analyzeSquat, state, squatPose(175), 4);
    expect(next.reps).toBe(1);
  });

  it('pauses without errors when key joints are not visible', () => {
    const state = createExerciseState();
    feed(analyzeSquat, state, squatPose(178), 3);
    const out = analyzeSquat(squatPose(95, { hipVisibility: 0.1 }), state);

    expect(out.reps).toBe(0);
    expect(out.phase).toBe('up');       // state frozen, not reset
    expect(out.driverAngle).toBe(0);    // signals "no measurement" to the UI
  });

  it('asks the user to turn sideways when facing the camera', () => {
    const state = createExerciseState();
    const pose = squatPose(178);
    // Shoulders wide apart relative to torso length ⇒ facing the camera.
    pose[11] = lm(0.3, 0.3, 0.95);
    pose[12] = lm(0.7, 0.3, 0.85);
    const out = analyzeSquat(pose, state);

    expect(out.detectedError).toMatch(/side/i);
    expect(out.isGoodForm).toBe(false);
  });
});

// ─── Push-up ─────────────────────────────────────────────────────────────────

describe('analyzePushUp', () => {
  it('counts a full push-up rep', () => {
    const state = createExerciseState();
    feed(analyzePushUp, state, pushUpPose(175), 3);         // plank top
    feed(analyzePushUp, state, pushUpPose(90), 4);          // chest to floor
    const out = feed(analyzePushUp, state, pushUpPose(172), 4);

    expect(out.reps).toBe(1);
  });

  it('rejects the rep when the hips sag out of the plank line', () => {
    const state = createExerciseState();
    feed(analyzePushUp, state, pushUpPose(175), 3);
    feed(analyzePushUp, state, pushUpPose(90), 3);
    feed(analyzePushUp, state, pushUpPose(90, { hipSag: true }), 3);
    const outputs = feedAll(analyzePushUp, state, pushUpPose(172), 4);

    expect(state.reps).toBe(0);
    expect(outputs.some((o) => /didn't count/i.test(o.detectedError))).toBe(true);
  });

  it('refuses to count while the user is standing (torso not horizontal)', () => {
    const state = createExerciseState();
    const standing = pushUpPose(175);
    // Torso vertical: hip directly below shoulder.
    standing[23] = lm(0.3, 0.9, 0.95);
    standing[24] = lm(0.32, 0.9, 0.85);
    const out = analyzePushUp(standing, state);

    expect(out.detectedError).toMatch(/push-up position/i);
  });
});

// ─── Shoulder press ──────────────────────────────────────────────────────────

describe('analyzeShoulderPress', () => {
  it('counts a rep only when the wrist actually travels overhead', () => {
    const state = createExerciseState();
    feed(analyzeShoulderPress, state, pressPose('racked'), 4);
    const out = feed(analyzeShoulderPress, state, pressPose('lockout-overhead'), 4);

    expect(out.reps).toBe(1);
  });

  it('rejects an arm extension that locks out BELOW the shoulder', () => {
    const state = createExerciseState();
    feed(analyzeShoulderPress, state, pressPose('racked'), 4);
    const outputs = feedAll(analyzeShoulderPress, state, pressPose('lockout-low'), 4);

    expect(state.reps).toBe(0);
    expect(outputs.some((o) => /overhead/i.test(o.detectedError))).toBe(true);
  });

  // Pressing one arm overhead while the other stays racked is half a rep, but the
  // analyzer used to follow whichever arm the model tracked better and score it.
  it('does not count a rep when only one arm presses overhead', () => {
    const state = createExerciseState();
    feed(analyzeShoulderPress, state, pressPose('racked'), 4);
    const outputs = feedAll(analyzeShoulderPress, state, oneArmPressPose(), 6);

    expect(state.reps).toBe(0);
    expect(outputs.some((o) => /both arms/i.test(o.feedback))).toBe(true);
  });

  it('still counts the rep when both arms lock out overhead', () => {
    const state = createExerciseState();
    feed(analyzeShoulderPress, state, pressPose('racked'), 4);
    feed(analyzeShoulderPress, state, pressPose('lockout-overhead'), 4);

    expect(state.reps).toBe(1);
  });

  // Filmed from the side the far arm drops below the visibility floor. One arm is
  // then all we can see, so the both-arms rule has to stand down or the set counts
  // nothing at all.
  it('falls back to the single visible arm when the other is not tracked', () => {
    const state = createExerciseState();
    feed(analyzeShoulderPress, state, hideRight(pressPose('racked')), 4);
    const out = feed(analyzeShoulderPress, state, hideRight(pressPose('lockout-overhead')), 4);

    expect(out.reps).toBe(1);
  });
});

// ─── Bicep curl ──────────────────────────────────────────────────────────────

describe('analyzeBicepCurl', () => {
  it('counts a full curl (extend → peak → extend)', () => {
    const state = createExerciseState();
    feed(analyzeBicepCurl, state, curlPose(170), 3);        // extended
    feed(analyzeBicepCurl, state, curlPose(40), 4);         // fully curled
    const out = feed(analyzeBicepCurl, state, curlPose(165), 4);

    expect(out.reps).toBe(1);
  });

  it('does not count a partial curl that never reaches the peak threshold', () => {
    const state = createExerciseState();
    feed(analyzeBicepCurl, state, curlPose(170), 3);
    feed(analyzeBicepCurl, state, curlPose(90), 4);         // 90° > peakAngle 60° — not a full curl
    const out = feed(analyzeBicepCurl, state, curlPose(170), 4);

    expect(out.reps).toBe(0);
  });

  // Curling one arm is half a rep, but the analyzer used to follow whichever arm the
  // model tracked better and score it as a full one.
  it('does not count a rep when only one arm curls', () => {
    const state = createExerciseState();
    feed(analyzeBicepCurl, state, curlPose(170), 3);
    const peak = feedAll(analyzeBicepCurl, state, oneArmCurlPose(), 4);
    feed(analyzeBicepCurl, state, curlPose(170), 4);

    expect(state.reps).toBe(0);
    expect(peak.some((o) => /both arms/i.test(o.feedback))).toBe(true);
  });

  // Swinging the elbows forward heaves the weight with the shoulders. The elbow angle
  // traces the same arc as a strict rep, so only the upper-arm drift can catch it.
  // Calibrated from bicepcurl-set1-good/-bad: clean reps drift 3-8°, swung ones 13-96°.
  it('rejects a rep whose elbows swing away from the sides', () => {
    const state = createExerciseState();
    feed(analyzeBicepCurl, state, curlPose(170), 3);                    // at rest — sets the baseline
    const swung = feedAll(analyzeBicepCurl, state, curlPose(40, { swing: 40 }), 4);
    const out = feed(analyzeBicepCurl, state, curlPose(170), 4);

    expect(out.reps).toBe(0);
    expect(swung.some((o) => /swing/i.test(o.feedback))).toBe(true);
  });

  it('still counts a strict curl with the elbows pinned', () => {
    const state = createExerciseState();
    feed(analyzeBicepCurl, state, curlPose(170), 3);
    feed(analyzeBicepCurl, state, curlPose(40, { swing: 5 }), 4);       // ordinary sway, not a heave
    const out = feed(analyzeBicepCurl, state, curlPose(170), 4);

    expect(out.reps).toBe(1);
  });

  // Each hand should stay stacked on its own elbow. Calibrated from the same fixtures:
  // clean reps stayed within 0.20 of the upper-arm length, bad ones reached 0.34-1.01.
  // Upper arm is 0.2 long in these synthetic poses, so 0.1 ≈ a ratio of 0.5.
  it('rejects a rep where the hands drift off the elbow line', () => {
    const state = createExerciseState();
    feed(analyzeBicepCurl, state, frontCurlPose('extended'), 3);
    const off = feedAll(analyzeBicepCurl, state, frontCurlPose('curled', { handOffsetX: 0.1 }), 4);
    const out = feed(analyzeBicepCurl, state, frontCurlPose('extended'), 4);

    expect(out.reps).toBe(0);
    expect(off.some((o) => /elbow/i.test(o.feedback))).toBe(true);
  });

  // Applied per arm and independently: one bad arm is enough to throw the rep out.
  it('rejects the rep when only one hand leaves its elbow line', () => {
    const state = createExerciseState();
    feed(analyzeBicepCurl, state, frontCurlPose('extended'), 3);
    feed(analyzeBicepCurl, state, frontCurlPose('curled', { handOffsetX: 0.1, leftOnly: true }), 4);
    const out = feed(analyzeBicepCurl, state, frontCurlPose('extended'), 4);

    expect(out.reps).toBe(0);
  });

  it('tolerates the ordinary sideways travel of a clean curl', () => {
    const state = createExerciseState();
    feed(analyzeBicepCurl, state, frontCurlPose('extended'), 3);
    feed(analyzeBicepCurl, state, frontCurlPose('curled', { handOffsetX: 0.03 }), 4); // ratio 0.15
    const out = feed(analyzeBicepCurl, state, frontCurlPose('extended'), 4);

    expect(out.reps).toBe(1);
  });

  // Filmed side-on the far arm drops out. One arm is then all we can see, so the
  // both-arms rule has to stand down or the set counts nothing at all.
  it('falls back to the single visible arm when the other is not tracked', () => {
    const state = createExerciseState();
    feed(analyzeBicepCurl, state, hideRight(curlPose(170)), 3);
    feed(analyzeBicepCurl, state, hideRight(curlPose(40)), 4);
    const out = feed(analyzeBicepCurl, state, hideRight(curlPose(165)), 4);

    expect(out.reps).toBe(1);
  });
});

// ─── Lateral raise ───────────────────────────────────────────────────────────

describe('analyzeLateralRaise', () => {
  it('counts a raise to shoulder height and back down', () => {
    const state = createExerciseState();
    feed(analyzeLateralRaise, state, raisePose(10), 3);     // arms at sides
    feed(analyzeLateralRaise, state, raisePose(85), 4);     // raised past peak 75°
    const out = feed(analyzeLateralRaise, state, raisePose(15), 4);

    expect(out.reps).toBe(1);
  });

  it('flags a shoulder-press-like movement (wrist far above shoulder) as the wrong exercise', () => {
    const state = createExerciseState();
    const pose = raisePose(85);
    pose[15] = lm(0.55, 0.1, 0.95); // wrist way overhead
    pose[16] = lm(0.57, 0.1, 0.85);
    const out = analyzeLateralRaise(pose, state);

    expect(out.detectedError).toMatch(/wrong exercise/i);
  });

  // Turning around below shoulder height leaves the phase machine in "up", so the rest
  // transition that holds every "didn't count" message never runs. The rep was correctly
  // rejected and the lifter heard nothing about it for the whole set.
  it('says why a raise that stops below shoulder height did not count', () => {
    const state = createExerciseState();
    feed(analyzeLateralRaise, state, raisePose(10), 3);
    feed(analyzeLateralRaise, state, raisePose(60), 4);      // short of the 75° gate
    const back = feedAll(analyzeLateralRaise, state, raisePose(10), 4);

    expect(state.reps).toBe(0);
    expect(back.some((o) => /level with your shoulders/i.test(o.feedback))).toBe(true);
  });

  it('stays quiet about partials when the rep actually counted', () => {
    const state = createExerciseState();
    feed(analyzeLateralRaise, state, raisePose(10), 3);
    feed(analyzeLateralRaise, state, raisePose(85), 4);
    const back = feedAll(analyzeLateralRaise, state, raisePose(10), 6);

    expect(state.reps).toBe(1);
    expect(back.some((o) => /level with your shoulders/i.test(o.feedback))).toBe(false);
  });

  // Arms at the top of an honest raise sit a little above the shoulder line. The old
  // 0.08 margin was inside that range and called a good rep the wrong exercise.
  it('does not mistake a normal raise peak for a shoulder press', () => {
    const state = createExerciseState();
    const pose = raisePose(85);
    pose[15] = lm(0.55, pose[11].y - 0.09, 0.95);   // wrist 0.09 above the shoulder
    pose[16] = lm(0.45, pose[12].y - 0.09, 0.95);
    const out = analyzeLateralRaise(pose, state);

    expect(out.detectedError).not.toMatch(/wrong exercise/i);
  });

  // A shoulder press used to score full lateral-raise reps: the wrong-exercise check
  // only skipped the frames where the arms were overhead, leaving the phase machine
  // mid-rep, so the rep completed on the way back down. It has to reject the rep.
  it('throws out the rep when the arms carry on overhead', () => {
    const state = createExerciseState();
    feed(analyzeLateralRaise, state, raisePose(10), 3);
    feed(analyzeLateralRaise, state, raisePose(85), 4);        // past the raise gate
    const over = feedAll(analyzeLateralRaise, state, raisePose(140), 4); // ...and onwards, overhead
    const out = feed(analyzeLateralRaise, state, raisePose(10), 4);

    expect(out.reps).toBe(0);
    expect(over.some((o) => /out to the sides/i.test(o.feedback))).toBe(true);
  });

  it('does not count a rep when only one arm is raised', () => {
    const state = createExerciseState();
    feed(analyzeLateralRaise, state, raisePose(10), 3);
    const peak = feedAll(analyzeLateralRaise, state, oneArmRaisePose(), 4);
    feed(analyzeLateralRaise, state, raisePose(10), 4);

    expect(state.reps).toBe(0);
    expect(peak.some((o) => /both arms/i.test(o.feedback))).toBe(true);
  });

  it('falls back to the single visible arm when the other is not tracked', () => {
    const state = createExerciseState();
    feed(analyzeLateralRaise, state, hideRight(raisePose(10)), 3);
    feed(analyzeLateralRaise, state, hideRight(raisePose(85)), 4);
    const out = feed(analyzeLateralRaise, state, hideRight(raisePose(15)), 4);

    expect(out.reps).toBe(1);
  });
});

// ─── Tricep dip ──────────────────────────────────────────────────────────────

describe('analyzeTricepDip', () => {
  it('counts a full dip (lockout → bottom → lockout)', () => {
    const state = createExerciseState();
    feed(analyzeTricepDip, state, dipPose(170), 3);
    feed(analyzeTricepDip, state, dipPose(85), 4);          // below depth 100°
    const out = feed(analyzeTricepDip, state, dipPose(165), 4);

    expect(out.reps).toBe(1);
  });

  it('rejects hands-overhead positions as the wrong exercise', () => {
    const state = createExerciseState();
    const out = analyzeTricepDip(dipPose(170, { wristAboveShoulder: true }), state);
    expect(out.detectedError).toMatch(/wrong exercise/i);
  });

  // Bending the arms while the body sits still traces the same elbow angle as a dip.
  // An arm folded flat in the lap scored a rep this way in tricepdip-set1.
  it('rejects arms bending while the body stays put', () => {
    const state = createExerciseState();
    feed(analyzeTricepDip, state, dipPose(170), 3);
    feed(analyzeTricepDip, state, dipPose(85, { bodyStill: true }), 4);
    const back = feedAll(analyzeTricepDip, state, dipPose(170), 4);

    expect(state.reps).toBe(0);
    expect(back.some((o) => /whole body/i.test(o.feedback))).toBe(true);
  });

  // Sitting back down between reps used to bank a descent that pre-paid for the next
  // rep, so the height reference has to be retaken at the top of every rep.
  it('does not let sitting back down pay for the next rep', () => {
    const state = createExerciseState();
    feed(analyzeTricepDip, state, dipPose(170), 2);          // standing tall-ish
    feed(analyzeTricepDip, state, dipPose(175), 3);          // settles at the top
    feed(analyzeTricepDip, state, dipPose(85, { bodyStill: true }), 4);
    const out = feed(analyzeTricepDip, state, dipPose(170), 4);

    expect(out.reps).toBe(0);
  });

  it('coaches a shallow dip that still counts', () => {
    const state = createExerciseState();
    feed(analyzeTricepDip, state, dipPose(170), 3);
    feed(analyzeTricepDip, state, dipPose(95), 4);           // past 100° gate, short of 90°
    const back = feedAll(analyzeTricepDip, state, dipPose(170), 4);

    expect(state.reps).toBe(1);
    expect(back.some((o) => /go deeper/i.test(o.feedback))).toBe(true);
  });

  // A dip is filmed from the side, so the far arm is normally occluded.
  it('counts on the single visible arm when the far arm is not tracked', () => {
    const state = createExerciseState();
    feed(analyzeTricepDip, state, hideRight(dipPose(170)), 3);
    feed(analyzeTricepDip, state, hideRight(dipPose(85)), 4);
    const out = feed(analyzeTricepDip, state, hideRight(dipPose(165)), 4);

    expect(out.reps).toBe(1);
  });

  // The tracked side used to be re-picked every frame from a noisy visibility score,
  // so a low-visibility far arm sitting at a wild angle could hijack the driver angle
  // mid-rep and fake a phase transition.
  it('ignores an untracked far arm stuck at a bent angle', () => {
    const state = createExerciseState();
    const bentFarArm = (pose: NormalizedLandmark[]) => {
      const p = hideRight(pose);
      p[14] = lm(0.5, 0.55, 0.1);  // right elbow
      p[16] = lm(0.62, 0.55, 0.1); // right wrist — arm bent hard, never moves
      return p;
    };
    feed(analyzeTricepDip, state, bentFarArm(dipPose(170)), 4);
    const out = feed(analyzeTricepDip, state, bentFarArm(dipPose(170)), 6);

    expect(out.reps).toBe(0);
  });
});

// ─── Lunge ─────────────────────────────────────────────────────────────────────

describe('analyzeLunge', () => {
  it('counts one rep for a full down-up cycle and does not double-count', () => {
    const state = createExerciseState();
    feed(analyzeLunge, state, lungePose(170), 3);          // standing tall
    feed(analyzeLunge, state, lungePose(75), 4);          // deep lunge (< depth 130°)
    feed(analyzeLunge, state, lungePose(170), 4);          // back up → rep counts
    const out = feed(analyzeLunge, state, lungePose(170), 10);

    expect(out.reps).toBe(1);
    expect(out.phase).toBe('up');
  });

  it('counts three consecutive reps', () => {
    const state = createExerciseState();
    for (let i = 0; i < 3; i++) {
      feed(analyzeLunge, state, lungePose(75), 4);
      feed(analyzeLunge, state, lungePose(170), 4);
    }
    expect(state.reps).toBe(3);
  });

  it('does not count a shallow lunge that never reaches depth', () => {
    const state = createExerciseState();
    feed(analyzeLunge, state, lungePose(170), 3);
    feed(analyzeLunge, state, lungePose(140), 4);          // between depth 130° and lockout 155°
    const out = feed(analyzeLunge, state, lungePose(170), 4);

    expect(out.reps).toBe(0);
  });

  it('rejects a rep when the torso leans forward, then counts the next clean rep', () => {
    const state = createExerciseState();
    feed(analyzeLunge, state, lungePose(170), 3);          // standing
    feed(analyzeLunge, state, lungePose(75), 3);          // enter depth cleanly
    feed(analyzeLunge, state, lungePose(75, { lean: true }), 3); // lean → latch fault
    const standUp = feedAll(analyzeLunge, state, lungePose(170), 4); // rep rejected here

    expect(state.reps).toBe(0);
    expect(
      standUp.some(o => /didn't count/i.test(o.feedback) || /didn't count/i.test(o.detectedError)),
    ).toBe(true);

    // The fault latch must reset — the next clean rep counts.
    feed(analyzeLunge, state, lungePose(75), 4);
    feed(analyzeLunge, state, lungePose(170), 4);
    expect(state.reps).toBe(1);
  });

  it('pauses without errors when key joints are not visible', () => {
    const state = createExerciseState();
    const out = analyzeLunge(lungePose(115, { kneeVisibility: 0.1 }), state);

    expect(out.reps).toBe(0);
    expect(out.phase).toBe('up');
    expect(out.driverAngle).toBe(0);
  });

  // Recorded live: the back knee straightened to 162° while the front knee was still
  // 80° deep, and the analyzer — watching only the better-tracked back leg — scored a
  // rep the lifter never stood up for. One lunge counted twice.
  it('does not count when only the back knee straightens', () => {
    const state = createExerciseState();
    feed(analyzeLunge, state, splitLungePose(170, 170), 3);  // standing
    feed(analyzeLunge, state, splitLungePose(80, 100), 4);   // down in the lunge
    feed(analyzeLunge, state, splitLungePose(80, 170), 4);   // back leg only straightens

    expect(state.reps).toBe(0);
  });

  it('counts once the front knee straightens too', () => {
    const state = createExerciseState();
    feed(analyzeLunge, state, splitLungePose(170, 170), 3);
    feed(analyzeLunge, state, splitLungePose(80, 100), 4);
    feed(analyzeLunge, state, splitLungePose(80, 170), 4);   // still no rep
    expect(state.reps).toBe(0);

    feed(analyzeLunge, state, splitLungePose(170, 170), 4);  // actually stood up
    expect(state.reps).toBe(1);
  });

  // Filmed side-on the far leg can drop below the visibility floor. One leg is then all
  // we can see, so the both-knees rule has to stand down or the set counts nothing.
  it('falls back to the single visible leg when the other is not tracked', () => {
    const hideRight = (pose: NormalizedLandmark[]) => {
      const p = [...pose];
      for (const i of [24, 26, 28]) p[i] = lm(p[i].x, p[i].y, 0.1);
      return p;
    };
    const state = createExerciseState();
    feed(analyzeLunge, state, hideRight(lungePose(170)), 3);
    feed(analyzeLunge, state, hideRight(lungePose(75)), 4);
    const out = feed(analyzeLunge, state, hideRight(lungePose(170)), 4);

    expect(out.reps).toBe(1);
  });
});

// ─── Lunge depth coaching ────────────────────────────────────────────────────
// Thresholds calibrated from lunge-good/-bad fixtures: good reps bottomed out at
// 61-77 deg with the back knee 0.08-0.21 shin lengths off the floor; deliberately
// shallow ones sat at 104-126 deg and 0.59-0.82.

describe('lunge depth coaching', () => {
  /** Back knee dropped near the floor, shin roughly horizontal — a real bottom position. */
  const backKneeDown = (pose: NormalizedLandmark[]) => {
    const p = [...pose];
    p[26] = lm(0.35, 0.92, 0.85);
    return p;
  };

  it('rejects a lunge that stops above the depth gate, and says why', () => {
    const state = createExerciseState();
    feed(analyzeLunge, state, lungePose(170), 3);
    feed(analyzeLunge, state, lungePose(110), 4);   // shallow: above the 95 gate
    const outs = feedAll(analyzeLunge, state, lungePose(170), 4);

    expect(state.reps).toBe(0);
    expect(outs.some((o) => /not deep enough/i.test(o.feedback))).toBe(true);
  });

  it('stays silent on a dip that was never an attempt at a rep', () => {
    const state = createExerciseState();
    feed(analyzeLunge, state, lungePose(170), 3);
    feed(analyzeLunge, state, lungePose(150), 4);   // outside the near-miss band
    const outs = feedAll(analyzeLunge, state, lungePose(170), 4);

    expect(state.reps).toBe(0);
    expect(outs.every((o) => o.feedback === '')).toBe(true);
  });

  it('counts a deep rep but nudges when the back knee stays high', () => {
    const state = createExerciseState();
    feed(analyzeLunge, state, lungePose(170), 3);
    feed(analyzeLunge, state, lungePose(75), 4);    // deep knee, back knee still high
    const outs = feedAll(analyzeLunge, state, lungePose(170), 4);

    expect(state.reps).toBe(1);
    expect(outs.some((o) => /back knee closer to the floor/i.test(o.feedback))).toBe(true);
  });

  it('says nothing when the back knee actually reaches the floor', () => {
    const state = createExerciseState();
    feed(analyzeLunge, state, lungePose(170), 3);
    feed(analyzeLunge, state, backKneeDown(lungePose(75)), 4);
    const outs = feedAll(analyzeLunge, state, lungePose(170), 4);

    expect(state.reps).toBe(1);
    expect(outs.every((o) => o.feedback === '')).toBe(true);
  });
});

// ─── Shared invariants ───────────────────────────────────────────────────────

describe('exercise config invariants', () => {
  it('every extension exercise keeps a ≥25° hysteresis band between depth and lockout', () => {
    for (const [name, cfg] of Object.entries(EXERCISE_CONFIG)) {
      const c = cfg as { depthAngle?: number; lockoutAngle?: number; peakAngle?: number; restAngle?: number };
      if (c.depthAngle !== undefined && c.lockoutAngle !== undefined) {
        expect(c.lockoutAngle - c.depthAngle, `${name} hysteresis`).toBeGreaterThanOrEqual(25);
      } else {
        // flexion exercises: band between peak and rest, direction depends on the movement
        expect(Math.abs((c.restAngle ?? 0) - (c.peakAngle ?? 0)), `${name} hysteresis`).toBeGreaterThanOrEqual(25);
      }
    }
  });

  it('createExerciseState starts clean', () => {
    expect(createExerciseState()).toEqual({
      reps: 0,
      phase: 'up',
      hitDepthThisRep: false,
      hitAdvisoryDepthThisRep: false,
      hitOverheadThisRep: false,
      backKneeNearFloorThisRep: false,
      elbowDriftBaseline: [Infinity, Infinity],
      peakProgressSinceRest: 0,
      hipTopY: Infinity,
      bodyLoweredThisRep: false,
      peakSinceDepth: 0,
      troughSinceLockout: Infinity,
      formBrokenThisRep: false,
      formFaultMsg: '',
      formFaultFrames: 0,
      phaseStableFrames: 0,
    });
  });
});

describe('smoothLandmarks', () => {
  it('blends x/y toward the new frame by alpha', () => {
    const prev = [lm(0, 0), lm(1, 1)];
    const next = [lm(1, 1), lm(0, 0)];
    const out = smoothLandmarks(prev, next, 0.25);
    expect(out[0].x).toBeCloseTo(0.25);
    expect(out[0].y).toBeCloseTo(0.25);
    expect(out[1].x).toBeCloseTo(0.75);
    expect(out[1].y).toBeCloseTo(0.75);
  });

  it('is a no-op at alpha = 1', () => {
    const prev = [lm(0, 0)];
    const next = [lm(1, 1)];
    const out = smoothLandmarks(prev, next, 1);
    expect(out[0].x).toBeCloseTo(1);
    expect(out[0].y).toBeCloseTo(1);
  });

  it('returns the new frame unchanged when there is no previous frame', () => {
    const next = [lm(0.3, 0.7)];
    const out = smoothLandmarks(null, next, 0.5);
    expect(out[0].x).toBeCloseTo(0.3);
    expect(out[0].y).toBeCloseTo(0.7);
  });

  it('returns the new frame unchanged when frame lengths differ', () => {
    const out = smoothLandmarks([lm(0, 0)], [lm(1, 1), lm(1, 1)], 0.5);
    expect(out).toHaveLength(2);
    expect(out[0].x).toBeCloseTo(1);
  });

  it('takes visibility from the new frame, not the blend', () => {
    const out = smoothLandmarks([lm(0, 0, 0.1)], [lm(1, 1, 0.9)], 0.5);
    expect(out[0].visibility).toBeCloseTo(0.9);
  });

  it('SMOOTHING_ALPHA is in (0, 1]', () => {
    expect(SMOOTHING_ALPHA).toBeGreaterThan(0);
    expect(SMOOTHING_ALPHA).toBeLessThanOrEqual(1);
  });
});

describe('near-miss lockout advisory', () => {
  // Drive a rep to the bottom, back up to `top`, then down again. Returns every
  // distinct feedback string the analyzer produced.
  function failedAscent(top: number): string[] {
    const state = createExerciseState();
    const said: string[] = [];
    const hold = (angle: number) => {
      for (let i = 0; i < 8; i++) {
        const fb = analyzeSquat(squatPose(angle), state).feedback;
        if (fb && said[said.length - 1] !== fb) said.push(fb);
      }
    };
    hold(175);  // standing
    hold(90);   // bottom
    hold(top);  // ascent stops here
    hold(90);   // sink back down — this is where the advisory fires
    return said;
  }

  it('says something when the ascent stops just short of lockout', () => {
    // Squat lockout is 165; 155 is inside the 20-degree near-miss band.
    expect(failedAscent(155)).toContain('Stand all the way up to finish the rep!');
  });

  it('stays quiet when the rep actually locks out', () => {
    expect(failedAscent(175)).not.toContain('Stand all the way up to finish the rep!');
  });

  it('stays quiet on a partial that never came close', () => {
    // 120 is far below lockout - 20: a partial rep, not a failed lockout.
    expect(failedAscent(120)).not.toContain('Stand all the way up to finish the rep!');
  });
});
