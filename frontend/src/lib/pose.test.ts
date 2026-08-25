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

/** Front-view bicep curl at a given elbow angle (180 = extended). */
function curlPose(elbowAngle: number): NormalizedLandmark[] {
  const pose = basePose();
  const shoulder = { x: 0.45, y: 0.3 };
  const hip = { x: 0.45, y: 0.65 };
  const elbow = { x: 0.45, y: 0.5 };
  // elbow→shoulder = (0,-0.2) (up). Rotate elbow→wrist from straight-down by phi.
  const phi = ((180 - elbowAngle) * Math.PI) / 180;
  const wrist = { x: elbow.x + 0.18 * Math.sin(phi), y: elbow.y + 0.18 * Math.cos(phi) };

  setPair(pose, 11, 12, shoulder.x, shoulder.y);
  setPair(pose, 13, 14, elbow.x, elbow.y);
  setPair(pose, 15, 16, wrist.x, wrist.y);
  setPair(pose, 23, 24, hip.x, hip.y);
  return pose;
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

/** Side-view tricep dip at a given elbow angle. Wrist stays below shoulder. */
function dipPose(elbowAngle: number, opts: { wristAboveShoulder?: boolean } = {}): NormalizedLandmark[] {
  const pose = basePose();
  const shoulder = { x: 0.5, y: 0.4 };
  const hip = { x: 0.5, y: 0.65 };
  const elbow = { x: 0.5, y: 0.55 };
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
});

// ─── Lunge ─────────────────────────────────────────────────────────────────────

describe('analyzeLunge', () => {
  it('counts one rep for a full down-up cycle and does not double-count', () => {
    const state = createExerciseState();
    feed(analyzeLunge, state, lungePose(170), 3);          // standing tall
    feed(analyzeLunge, state, lungePose(115), 4);          // deep lunge (< depth 130°)
    feed(analyzeLunge, state, lungePose(170), 4);          // back up → rep counts
    const out = feed(analyzeLunge, state, lungePose(170), 10);

    expect(out.reps).toBe(1);
    expect(out.phase).toBe('up');
  });

  it('counts three consecutive reps', () => {
    const state = createExerciseState();
    for (let i = 0; i < 3; i++) {
      feed(analyzeLunge, state, lungePose(115), 4);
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
    feed(analyzeLunge, state, lungePose(115), 3);          // enter depth cleanly
    feed(analyzeLunge, state, lungePose(115, { lean: true }), 3); // lean → latch fault
    const standUp = feedAll(analyzeLunge, state, lungePose(170), 4); // rep rejected here

    expect(state.reps).toBe(0);
    expect(
      standUp.some(o => /didn't count/i.test(o.feedback) || /didn't count/i.test(o.detectedError)),
    ).toBe(true);

    // The fault latch must reset — the next clean rep counts.
    feed(analyzeLunge, state, lungePose(115), 4);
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
      peakSinceDepth: 0,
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
