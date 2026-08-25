import { FilesetResolver, PoseLandmarker, type NormalizedLandmark } from "@mediapipe/tasks-vision";

// --- Visibility — exposed as the single source of truth for both the analyzer
// internal gate AND the upstream "step back" warning in LiveSessionView.
// One knob, not two. Keep at 0.3 unless you have data showing a worse failure mode.
export const MIN_LANDMARK_VISIBILITY = 0.3;

// 2 frames * ~66ms detection interval (DETECTION_INTERVAL_MS in LiveSessionView)
// = ~133ms minimum phase hold. Do NOT assume 60 fps when re-tuning — detection is
// throttled. 1 frame is no debounce (jitter spikes count); 3 frames was 200ms which
// killed real reps. 2 is the sweet spot.
const PHASE_DEBOUNCE_FRAMES = 2;

// Same idea for posture faults: a fault must hold this many consecutive frames before
// it rejects a rep, so a single jittery MediaPipe frame can't kill a good rep.
const FORM_FAULT_DEBOUNCE_FRAMES = 2;

// Per-exercise threshold config. Single source of truth — tune here, not in the analyzers.
//
// Hysteresis band (gap between the two thresholds) MUST be at least 25°. Narrower
// invites threshold-edge oscillation false positives (jitter pumping the rep counter).
// MediaPipe lite produces ~±5° landmark noise on dynamic motion, so 25° is the floor.
//
// Two semantic shapes:
//   - extension exercises (Squat/PushUp/Lunge/ShoulderPress): joint flexes ("down"),
//     then extends past lockout to count the rep. Smaller angle = more bent.
//   - flexion exercises (BicepCurl/LateralRaise): joint flexes to peak, then returns
//     to rest to count. Field names are flipped to match the mental model.
//
// `advisoryDepthAngle` (extension only, optional): a STRICTER depth gate used purely
// for coaching feedback. If a rep counts but never crossed advisoryDepthAngle, we
// surface "Go deeper" without blocking the count. Two-tier: count loose, coach strict.
// NOT `as const`: the replay sweep (frontend/scripts/replay.ts) temporarily mutates
// these while grid-searching. Nothing in app code should ever write to them.
export const EXERCISE_CONFIG = {
  Squat:         { depthAngle: 140, lockoutAngle: 165, advisoryDepthAngle: 100 },
  PushUp:        { depthAngle: 120, lockoutAngle: 160, advisoryDepthAngle: 100 },
  ShoulderPress: { depthAngle: 110, lockoutAngle: 155 },
  Lunge:         { depthAngle: 130, lockoutAngle: 155 },
  BicepCurl:     { peakAngle: 60,   restAngle: 150 },
  LateralRaise:  { peakAngle: 75,   restAngle: 30 },
  TricepDip:     { depthAngle: 100, lockoutAngle: 150 },
};

// Squat is judged in profile (side view). shoulderWidth / torsoLength below this
// ratio ⇒ the user is sideways to the camera; above ⇒ facing it (counting paused).
const SQUAT_SIDE_VIEW_MAX_RATIO = 0.45;
// Chest-collapse detection via back lean. We measure how much more the back tilts
// forward than the shin ("backExcess", in degrees): a balanced squat keeps the back
// roughly parallel to the shin, while a chest-collapse pitches the back far more
// forward. Depth-robust — both back and shin lean as you descend, so going deep with
// good form keeps the excess low. Calibrated from live data: good reps (incl. very
// deep, knee ~95°) topped out around 14°, while chest-collapse reps exceeded 25°.
const SQUAT_BACK_LEAN_MARGIN = 25;

// PushUp plank-straightness gate: shoulder→hip→knee below this (degrees) means the
// hips are sagging/piking enough to reject the rep. Conservative to avoid false faults.
const PUSHUP_PLANK_ANGLE = 150;

// Lunge torso-lean gate: shoulder→hip→knee torso pitch below this rejects the rep.
const LUNGE_LEAN_ANGLE = 55;

// --- Universal Tracking State ---
export type ExerciseAnalysis = {
  reps: number;
  phase: "up" | "down";
  detectedError: string;
  feedback: string;
  isGoodForm: boolean;
  driverAngle: number; // the joint angle that drives rep counting (for live overlay/debug)
};

export type ExerciseState = {
  reps: number;
  phase: "up" | "down";
  hitDepthThisRep: boolean;
  hitAdvisoryDepthThisRep: boolean;
  hitOverheadThisRep: boolean; // ShoulderPress discriminator: wrist passed above shoulder during this rep
  peakSinceDepth: number;      // highest driver angle since the last time we were below depth — powers the near-miss lockout cue
  formBrokenThisRep: boolean;  // latched true if a posture fault occurs mid-rep — blocks the count
  formFaultMsg: string;        // reason for the rejection, spoken when the rep is thrown out
  formFaultFrames: number;     // consecutive frames the fault condition has held (debounce)
  phaseStableFrames: number;
};

export function createExerciseState(): ExerciseState {
  return {
    reps: 0,
    phase: "up",
    hitDepthThisRep: false,
    hitAdvisoryDepthThisRep: false,
    hitOverheadThisRep: false,
    peakSinceDepth: 0,
    formBrokenThisRep: false,
    formFaultMsg: "",
    formFaultFrames: 0,
    phaseStableFrames: 0,
  };
}

// Latch a posture fault for the current rep. Keeps the first fault's message so an
// earlier fault in the rep isn't overwritten by a later frame. A latched fault blocks
// the rep from counting at the lockout/rest transition.
function latchFormFault(state: ExerciseState, msg: string) {
  if (!state.formBrokenThisRep) {
    state.formFaultMsg = msg;
  }
  state.formBrokenThisRep = true;
}

// Debounce a posture fault: call EVERY frame of the active (down) phase with whether
// the fault condition currently holds. Returns true only once the condition has held
// for FORM_FAULT_DEBOUNCE_FRAMES consecutive frames — so a single noisy MediaPipe
// frame can't reject an otherwise-good rep. A good frame resets the streak.
function confirmFormFault(state: ExerciseState, faulted: boolean): boolean {
  state.formFaultFrames = faulted ? state.formFaultFrames + 1 : 0;
  return state.formFaultFrames >= FORM_FAULT_DEBOUNCE_FRAMES;
}

// How far short of lockout still counts as "you nearly had it". A rep that peaks
// inside this band gets a spoken cue; one that never got close was a partial, not a
// failed lockout, and stays silent.
const LOCKOUT_NEAR_MISS_DEGREES = 20;

// Near-miss lockout advisory (extension exercises). The lifter came out of the bottom
// but stopped short of the lockout gate, so the rep correctly did not count — and
// before this, nothing told them why. Call once per frame with the driver angle.
// Fires at the moment they sink back down below depth, so it reads as feedback on the
// rep just missed rather than a nag mid-ascent. Returns "" when there is nothing to say.
function lockoutAdvisory(
  state: ExerciseState,
  angle: number,
  depthAngle: number,
  lockoutAngle: number,
  cue: string,
): string {
  if (angle >= depthAngle) {
    if (angle > state.peakSinceDepth) state.peakSinceDepth = angle;
    return "";
  }
  const nearMiss =
    state.peakSinceDepth >= lockoutAngle - LOCKOUT_NEAR_MISS_DEGREES &&
    state.peakSinceDepth < lockoutAngle;
  state.peakSinceDepth = 0;
  return nearMiss ? cue : "";
}

// --- MediaPipe Initialization ---
type PoseRuntime = {
  landmarker: PoseLandmarker;
};

let runtimePromise: Promise<PoseRuntime> | null = null;

export async function getPoseRuntime(): Promise<PoseRuntime> {
  if (runtimePromise) return runtimePromise;

  const load = (async () => {
    const vision = await FilesetResolver.forVisionTasks(
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.32/wasm"
    );

    const landmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath:
          "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
      },
      runningMode: "VIDEO",
      numPoses: 1,
    });

    return { landmarker };
  })();

  // Don't cache a rejected promise: if the model/wasm download fails (offline,
  // CDN outage), the next call should retry instead of failing forever.
  runtimePromise = load;
  load.catch(() => {
    if (runtimePromise === load) runtimePromise = null;
  });

  return load;
}

// --- Math Helpers ---
function calculateAngle(a: NormalizedLandmark, b: NormalizedLandmark, c: NormalizedLandmark): number {
  const radians = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(a.y - b.y, a.x - b.x);
  let angle = Math.abs((radians * 180.0) / Math.PI);
  if (angle > 180.0) angle = 360 - angle;
  return angle;
}

function isVisible(lm: NormalizedLandmark): boolean {
  return (lm.visibility ?? 0) >= MIN_LANDMARK_VISIBILITY;
}

// Returns the angle (0–180°) of the shoulder→hip vector measured from horizontal.
// 0° = perfectly horizontal (lying down); 90° = perfectly vertical (upright).
// Using atan2 on normalized [0,1] coords avoids the raw |dy|<|dx| aspect-ratio trap.
function torsoAngleDeg(shoulder: NormalizedLandmark, hip: NormalizedLandmark): number {
  return Math.abs(Math.atan2(hip.y - shoulder.y, hip.x - shoulder.x) * 180 / Math.PI);
}

// > 45° from horizontal → standing/upright (squat, lunge, curl, press, raise)
function isTorsoUpright(shoulder: NormalizedLandmark, hip: NormalizedLandmark): boolean {
  return torsoAngleDeg(shoulder, hip) > 45;
}

// ≤ 45° from horizontal → lying prone (push-up)
function isTorsoHorizontal(shoulder: NormalizedLandmark, hip: NormalizedLandmark): boolean {
  return torsoAngleDeg(shoulder, hip) <= 45;
}

// Exponential moving average over landmark positions, applied before ANY analyzer
// runs. `alpha` is the weight of the new frame: 1 = no smoothing, smaller = smoother
// but laggier. MediaPipe lite carries roughly ±5° of angular noise on dynamic motion,
// which is what forces the wide hysteresis band and the phase debounce; damping it
// lets both tighten.
//
// MUST be called identically from LiveSessionView and from the replay harness —
// if the two paths differ, recorded fixtures stop describing live behaviour.
//
// ponytail: plain EMA, uniform lag at every speed. If the lag is perceptible at the
// top of a fast rep, upgrade to a One-Euro filter (speed-adaptive alpha).
export function smoothLandmarks(
  prev: NormalizedLandmark[] | null,
  next: NormalizedLandmark[],
  alpha: number,
): NormalizedLandmark[] {
  if (!prev || prev.length !== next.length) return next;
  return next.map((n, i) => ({
    ...n,
    x: prev[i].x + (n.x - prev[i].x) * alpha,
    y: prev[i].y + (n.y - prev[i].y) * alpha,
  }));
}

// Starting value only — replaced by the sweep result in Task 6 of the pose
// calibration plan. Do not tune by feel.
export const SMOOTHING_ALPHA = 0.6;

// --- 1. SQUAT LOGIC ---
export function analyzeSquat(pose: NormalizedLandmark[], state: ExerciseState): ExerciseAnalysis {
  const cfg = EXERCISE_CONFIG.Squat;
  const leftHip = pose[23], rightHip = pose[24];
  const leftKnee = pose[25], rightKnee = pose[26];
  const leftAnkle = pose[27], rightAnkle = pose[28];
  const leftShoulder = pose[11], rightShoulder = pose[12];

  const useLeft = (leftHip.visibility ?? 0) > (rightHip.visibility ?? 0);
  const hip = useLeft ? leftHip : rightHip;
  const knee = useLeft ? leftKnee : rightKnee;
  const ankle = useLeft ? leftAnkle : rightAnkle;
  const shoulder = useLeft ? leftShoulder : rightShoulder;

  // Knee deliberately excluded from this bail: a forward lean occludes it (low
  // confidence) but it stays in frame between the hip and ankle, and MediaPipe still
  // estimates its position — which is exactly what the shoulder-over-knee check needs.
  if (!isVisible(hip) || !isVisible(ankle)) {
    return { reps: state.reps, phase: state.phase, detectedError: "", feedback: "", isGoodForm: true, driverAngle: 0 };
  }
  if (!isTorsoUpright(shoulder, hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "Stand upright for squats", feedback: "Stand up straight facing sideways to start counting.", isGoodForm: false, driverAngle: 0 };
  }
  // Side-view gate (hard enforce): the chest-over-knee check below only makes sense
  // in profile. When facing the camera the shoulders are wide apart relative to the
  // torso; sideways they overlap. Torso length via hypot so a deep lean doesn't
  // distort the ratio. Returning here pauses counting until the user turns.
  const shoulderWidth = Math.abs(leftShoulder.x - rightShoulder.x);
  const torsoLen = Math.hypot(shoulder.x - hip.x, shoulder.y - hip.y);
  const sideView = torsoLen > 0 && shoulderWidth / torsoLen < SQUAT_SIDE_VIEW_MAX_RATIO;
  if (!sideView) {
    return { reps: state.reps, phase: state.phase, detectedError: "Turn to your side", feedback: "Stand sideways to the camera for squats.", isGoodForm: false, driverAngle: 0 };
  }

  const kneeAngle = calculateAngle(hip, knee, ankle);

  // Tell the lifter when an ascent stopped just short of lockout. The rep is
  // correctly not counted; this is the missing half — saying why.
  let feedback = lockoutAdvisory(state, kneeAngle, EXERCISE_CONFIG.Squat.depthAngle, EXERCISE_CONFIG.Squat.lockoutAngle,
    "Stand all the way up to finish the rep!");
  let detectedError = "";
  let isGoodForm = true;

  // Chest-collapse fault: how far does the back tilt forward beyond the shin? Both the
  // back (shoulder→hip) and shin (knee→ankle) tilt as you descend, so the EXCESS of
  // back-lean over shin-lean isolates "chest dropping forward" independent of depth.
  // A single bad frame latches the fault so the lockout transition throws the rep out.
  if (state.phase === "down") {
    const backFromVert = Math.atan2(Math.abs(hip.x - shoulder.x), Math.abs(hip.y - shoulder.y)) * 180 / Math.PI;
    const shinFromVert = Math.atan2(Math.abs(knee.x - ankle.x), Math.abs(knee.y - ankle.y)) * 180 / Math.PI;
    const backExcess = backFromVert - shinFromVert;

    if (confirmFormFault(state, backExcess > SQUAT_BACK_LEAN_MARGIN)) {
      detectedError = "Chest dropping forward";
      feedback = "Keep your chest up — sit back into your heels.";
      isGoodForm = false;
      latchFormFault(state, "Chest dropped too far forward — that rep didn't count!");
    }
  }

  if (kneeAngle < cfg.depthAngle) {
    if (state.phase === "up") {
      state.phaseStableFrames++;
      if (state.phaseStableFrames >= PHASE_DEBOUNCE_FRAMES) {
        state.phase = "down";
        state.hitDepthThisRep = true;
        state.phaseStableFrames = 0;
      }
    } else {
      state.hitDepthThisRep = true;
      state.phaseStableFrames = 0;
    }
    // Strict-form advisory tracking — independent of counting gate.
    if (kneeAngle < cfg.advisoryDepthAngle) {
      state.hitAdvisoryDepthThisRep = true;
    }
  }
  else if (kneeAngle > cfg.lockoutAngle && state.phase === "down") {
    state.phaseStableFrames++;
    if (state.phaseStableFrames >= PHASE_DEBOUNCE_FRAMES) {
      state.phase = "up";
      state.phaseStableFrames = 0;
      if (state.hitDepthThisRep && !state.formBrokenThisRep) {
        state.reps += 1;
        if (!state.hitAdvisoryDepthThisRep) {
          // Counted, but didn't reach strict-form depth — coach without blocking.
          feedback = "Go deeper for full ROM!";
        }
      } else if (state.hitDepthThisRep && state.formBrokenThisRep) {
        detectedError = "Didn't count — fix form.";
        feedback = state.formFaultMsg || "Fix your form — that rep didn't count!";
        isGoodForm = false;
      } else {
        detectedError = "Half rep detected.";
        feedback = "Go deeper!";
        isGoodForm = false;
      }
      // Reset per-rep latches for the next rep.
      state.hitDepthThisRep = false;
      state.hitAdvisoryDepthThisRep = false;
      state.formBrokenThisRep = false;
      state.formFaultMsg = "";
      state.formFaultFrames = 0;
    }
  }
  else if (state.phase === "up") {
    state.phaseStableFrames = 0;
  }

  return { reps: state.reps, phase: state.phase, detectedError, feedback, isGoodForm, driverAngle: kneeAngle };
}

// --- 2. PUSHUP LOGIC ---
export function analyzePushUp(pose: NormalizedLandmark[], state: ExerciseState): ExerciseAnalysis {
  const cfg = EXERCISE_CONFIG.PushUp;
  const leftShoulder = pose[11], rightShoulder = pose[12];
  const leftElbow = pose[13], rightElbow = pose[14];
  const leftWrist = pose[15], rightWrist = pose[16];
  const leftHip = pose[23], rightHip = pose[24];
  const leftKnee = pose[25], rightKnee = pose[26];

  const useLeft = (leftShoulder.visibility ?? 0) > (rightShoulder.visibility ?? 0);
  const shoulder = useLeft ? leftShoulder : rightShoulder;
  const elbow = useLeft ? leftElbow : rightElbow;
  const wrist = useLeft ? leftWrist : rightWrist;
  const hip = useLeft ? leftHip : rightHip;
  const knee = useLeft ? leftKnee : rightKnee;

  if (!isVisible(shoulder) || !isVisible(elbow) || !isVisible(wrist) || !isVisible(hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "", feedback: "", isGoodForm: true, driverAngle: 0 };
  }
  if (!isTorsoHorizontal(shoulder, hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "Get into push-up position", feedback: "Lie down facing sideways to start counting.", isGoodForm: false, driverAngle: 0 };
  }

  const elbowAngle = calculateAngle(shoulder, elbow, wrist);

  // Tell the lifter when an ascent stopped just short of lockout. The rep is
  // correctly not counted; this is the missing half — saying why.
  let feedback = lockoutAdvisory(state, elbowAngle, EXERCISE_CONFIG.PushUp.depthAngle, EXERCISE_CONFIG.PushUp.lockoutAngle,
    "Straighten your arms at the top!");
  let detectedError = "";
  let isGoodForm = true;

  // Plank-straightness check: shoulder→hip→knee should be near-straight (~180°).
  // A clearly bent torso means the hips are sagging or piking — latch the fault so
  // the rep is thrown out. Only checked when the knee is visible to avoid false faults.
  if (isVisible(knee) && state.phase === "down") {
    const bodyLineAngle = calculateAngle(shoulder, hip, knee);
    if (confirmFormFault(state, bodyLineAngle < PUSHUP_PLANK_ANGLE)) {
      detectedError = "Hips out of line";
      feedback = "Keep your body straight.";
      isGoodForm = false;
      latchFormFault(state, "Keep your body straight — that rep didn't count!");
    }
  }

  if (elbowAngle < cfg.depthAngle) {
    if (state.phase === "up") {
      state.phaseStableFrames++;
      if (state.phaseStableFrames >= PHASE_DEBOUNCE_FRAMES) {
        state.phase = "down";
        state.hitDepthThisRep = true;
        state.phaseStableFrames = 0;
      }
    } else {
      state.hitDepthThisRep = true;
      state.phaseStableFrames = 0;
    }
    if (elbowAngle < cfg.advisoryDepthAngle) {
      state.hitAdvisoryDepthThisRep = true;
    }
  }
  else if (elbowAngle > cfg.lockoutAngle && state.phase === "down") {
    state.phaseStableFrames++;
    if (state.phaseStableFrames >= PHASE_DEBOUNCE_FRAMES) {
      state.phase = "up";
      state.phaseStableFrames = 0;
      if (state.hitDepthThisRep && !state.formBrokenThisRep) {
        state.reps += 1;
        if (!state.hitAdvisoryDepthThisRep) {
          feedback = "Go deeper for full ROM!";
        }
      } else if (state.hitDepthThisRep && state.formBrokenThisRep) {
        detectedError = "Didn't count — fix form.";
        feedback = state.formFaultMsg || "Fix your form — that rep didn't count!";
        isGoodForm = false;
      } else {
        detectedError = "Half rep detected.";
        feedback = "Chest to the floor!";
        isGoodForm = false;
      }
      state.hitDepthThisRep = false;
      state.hitAdvisoryDepthThisRep = false;
      state.formBrokenThisRep = false;
      state.formFaultMsg = "";
      state.formFaultFrames = 0;
    }
  }
  else if (state.phase === "up") {
    state.phaseStableFrames = 0;
  }

  return { reps: state.reps, phase: state.phase, detectedError, feedback, isGoodForm, driverAngle: elbowAngle };
}

// --- 3. SHOULDER PRESS LOGIC ---
export function analyzeShoulderPress(pose: NormalizedLandmark[], state: ExerciseState): ExerciseAnalysis {
  const cfg = EXERCISE_CONFIG.ShoulderPress;
  const leftShoulder = pose[11], rightShoulder = pose[12];
  const leftElbow = pose[13], rightElbow = pose[14];
  const leftWrist = pose[15], rightWrist = pose[16];
  const leftHip = pose[23], rightHip = pose[24];

  const useLeft = (leftShoulder.visibility ?? 0) > (rightShoulder.visibility ?? 0);
  const shoulder = useLeft ? leftShoulder : rightShoulder;
  const elbow = useLeft ? leftElbow : rightElbow;
  const wrist = useLeft ? leftWrist : rightWrist;
  const hip = useLeft ? leftHip : rightHip;

  if (!isVisible(shoulder) || !isVisible(elbow) || !isVisible(wrist) || !isVisible(hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "", feedback: "", isGoodForm: true, driverAngle: 0 };
  }
  if (!isTorsoUpright(shoulder, hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "Stand upright for shoulder press", feedback: "Stand or sit upright facing the camera.", isGoodForm: false, driverAngle: 0 };
  }

  const elbowAngle = calculateAngle(shoulder, elbow, wrist);

  // Track whether the wrist passed above shoulder height during this rep.
  // wrist.y < shoulder.y in normalized coords (y increases downward) means wrist is overhead.
  // Only a true press drives wrist overhead; bicep curls never do.
  if (wrist.y < shoulder.y) {
    state.hitOverheadThisRep = true;
  }

  // Tell the lifter when an ascent stopped just short of lockout. The rep is
  // correctly not counted; this is the missing half — saying why.
  let feedback = lockoutAdvisory(state, elbowAngle, EXERCISE_CONFIG.ShoulderPress.depthAngle, EXERCISE_CONFIG.ShoulderPress.lockoutAngle,
    "Lock your elbows out overhead!");
  let detectedError = "";
  let isGoodForm = true;

  if (elbowAngle < cfg.depthAngle) {
    if (state.phase === "up") {
      state.phaseStableFrames++;
      if (state.phaseStableFrames >= PHASE_DEBOUNCE_FRAMES) {
        state.phase = "down";
        state.hitDepthThisRep = true;
        state.phaseStableFrames = 0;
      }
    } else {
      state.hitDepthThisRep = true;
      state.phaseStableFrames = 0;
    }
  }
  else if (elbowAngle > cfg.lockoutAngle && state.phase === "down") {
    state.phaseStableFrames++;
    if (state.phaseStableFrames >= PHASE_DEBOUNCE_FRAMES) {
      state.phase = "up";
      state.phaseStableFrames = 0;
      if (state.hitDepthThisRep && state.hitOverheadThisRep && !state.formBrokenThisRep) {
        state.reps += 1;
      } else if (state.hitDepthThisRep && !state.hitOverheadThisRep) {
        detectedError = "Press overhead.";
        feedback = "Drive the weight fully overhead — wrist above ear.";
        isGoodForm = false;
      } else if (state.hitDepthThisRep && state.formBrokenThisRep) {
        detectedError = "Didn't count — fix form.";
        feedback = state.formFaultMsg || "Fix your form — that rep didn't count!";
        isGoodForm = false;
      } else {
        detectedError = "No lockout.";
        feedback = "Lock out your elbows at the top!";
        isGoodForm = false;
      }
      state.hitDepthThisRep = false;
      state.hitOverheadThisRep = false;
      state.formBrokenThisRep = false;
      state.formFaultMsg = "";
      state.formFaultFrames = 0;
    }
  }
  else if (state.phase === "up") {
    state.phaseStableFrames = 0;
  }

  return { reps: state.reps, phase: state.phase, detectedError, feedback, isGoodForm, driverAngle: elbowAngle };
}

// --- 4. LUNGE LOGIC ---
// Stand sideways: front knee drives the rep count
export function analyzeLunge(pose: NormalizedLandmark[], state: ExerciseState): ExerciseAnalysis {
  const cfg = EXERCISE_CONFIG.Lunge;
  const leftShoulder = pose[11], rightShoulder = pose[12];
  const leftHip = pose[23], rightHip = pose[24];
  const leftKnee = pose[25], rightKnee = pose[26];
  const leftAnkle = pose[27], rightAnkle = pose[28];

  const useLeft = (leftKnee.visibility ?? 0) > (rightKnee.visibility ?? 0);
  const shoulder = useLeft ? leftShoulder : rightShoulder;
  const hip = useLeft ? leftHip : rightHip;
  const knee = useLeft ? leftKnee : rightKnee;
  const ankle = useLeft ? leftAnkle : rightAnkle;

  if (!isVisible(hip) || !isVisible(knee) || !isVisible(ankle) || !isVisible(shoulder)) {
    return { reps: state.reps, phase: state.phase, detectedError: "", feedback: "", isGoodForm: true, driverAngle: 0 };
  }
  if (!isTorsoUpright(shoulder, hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "Stand upright for lunges", feedback: "Stand up straight facing sideways to start counting.", isGoodForm: false, driverAngle: 0 };
  }

  const kneeAngle = calculateAngle(hip, knee, ankle);
  const torsoAngle = calculateAngle(shoulder, hip, knee);

  // Tell the lifter when an ascent stopped just short of lockout. The rep is
  // correctly not counted; this is the missing half — saying why.
  let feedback = lockoutAdvisory(state, kneeAngle, EXERCISE_CONFIG.Lunge.depthAngle, EXERCISE_CONFIG.Lunge.lockoutAngle,
    "Stand all the way up to finish the rep!");
  let detectedError = "";
  let isGoodForm = true;

  // Posture check: torso should stay tall through the lunge. A forward pitch past
  // the lean gate (held for the debounce window) throws the rep out.
  if (state.phase === "down") {
    if (confirmFormFault(state, torsoAngle < LUNGE_LEAN_ANGLE)) {
      detectedError = "Leaning forward";
      feedback = "Stay upright.";
      isGoodForm = false;
      latchFormFault(state, "Stay upright — that rep didn't count!");
    }
  }

  if (kneeAngle < cfg.depthAngle) {
    if (state.phase === "up") {
      state.phaseStableFrames++;
      if (state.phaseStableFrames >= PHASE_DEBOUNCE_FRAMES) {
        state.phase = "down";
        state.hitDepthThisRep = true;
        state.phaseStableFrames = 0;
      }
    } else {
      state.hitDepthThisRep = true;
      state.phaseStableFrames = 0;
    }
  }
  else if (kneeAngle > cfg.lockoutAngle && state.phase === "down") {
    state.phaseStableFrames++;
    if (state.phaseStableFrames >= PHASE_DEBOUNCE_FRAMES) {
      state.phase = "up";
      state.phaseStableFrames = 0;
      if (state.hitDepthThisRep && !state.formBrokenThisRep) {
        state.reps += 1;
      } else if (state.hitDepthThisRep && state.formBrokenThisRep) {
        detectedError = "Didn't count — fix form.";
        feedback = state.formFaultMsg || "Fix your form — that rep didn't count!";
        isGoodForm = false;
      } else {
        detectedError = "Not deep enough.";
        feedback = "Lower your back knee closer to the floor!";
        isGoodForm = false;
      }
      state.hitDepthThisRep = false;
      state.formBrokenThisRep = false;
      state.formFaultMsg = "";
      state.formFaultFrames = 0;
    }
  }
  else if (state.phase === "up") {
    state.phaseStableFrames = 0;
  }

  return { reps: state.reps, phase: state.phase, detectedError, feedback, isGoodForm, driverAngle: kneeAngle };
}

// --- 5. BICEP CURL LOGIC ---
// Flexion exercise. peakAngle = arm fully curled (small angle). restAngle = arm extended.
export function analyzeBicepCurl(pose: NormalizedLandmark[], state: ExerciseState): ExerciseAnalysis {
  const cfg = EXERCISE_CONFIG.BicepCurl;
  const leftShoulder = pose[11], rightShoulder = pose[12];
  const leftElbow = pose[13], rightElbow = pose[14];
  const leftWrist = pose[15], rightWrist = pose[16];
  const leftHip = pose[23], rightHip = pose[24];

  const useLeft = (leftElbow.visibility ?? 0) > (rightElbow.visibility ?? 0);
  const shoulder = useLeft ? leftShoulder : rightShoulder;
  const elbow = useLeft ? leftElbow : rightElbow;
  const wrist = useLeft ? leftWrist : rightWrist;
  const hip = useLeft ? leftHip : rightHip;

  if (!isVisible(shoulder) || !isVisible(elbow) || !isVisible(wrist) || !isVisible(hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "", feedback: "", isGoodForm: true, driverAngle: 0 };
  }
  if (!isTorsoUpright(shoulder, hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "Stand upright for curls", feedback: "Stand upright facing the camera to start counting.", isGoodForm: false, driverAngle: 0 };
  }
  // At "up" (rest/extended) phase the arm should hang below the shoulder.
  // If the wrist is well above shoulder height at rest it's a press starting position, not a curl.
  // Tolerance 0.08 in normalized space covers natural arm-length variation.
  if (state.phase === "up" && wrist.y < shoulder.y - 0.08) {
    return { reps: state.reps, phase: state.phase, detectedError: "Wrong exercise", feedback: "Lower your hands to starting position for a curl.", isGoodForm: false, driverAngle: 0 };
  }

  const elbowAngle = calculateAngle(shoulder, elbow, wrist);

  let feedback = "";
  let detectedError = "";
  let isGoodForm = true;

  // "down" phase = peak (curled, small angle)
  if (elbowAngle < cfg.peakAngle) {
    if (state.phase === "up") {
      state.phaseStableFrames++;
      if (state.phaseStableFrames >= PHASE_DEBOUNCE_FRAMES) {
        state.phase = "down";
        state.hitDepthThisRep = true;
        state.phaseStableFrames = 0;
      }
    } else {
      state.hitDepthThisRep = true;
      state.phaseStableFrames = 0;
    }
  }
  // "up" phase = rest (extended, large angle) → count rep on transition
  else if (elbowAngle > cfg.restAngle && state.phase === "down") {
    state.phaseStableFrames++;
    if (state.phaseStableFrames >= PHASE_DEBOUNCE_FRAMES) {
      state.phase = "up";
      state.phaseStableFrames = 0;
      if (state.hitDepthThisRep && !state.formBrokenThisRep) {
        state.reps += 1;
      } else if (state.hitDepthThisRep && state.formBrokenThisRep) {
        detectedError = "Didn't count — fix form.";
        feedback = state.formFaultMsg || "Fix your form — that rep didn't count!";
        isGoodForm = false;
      } else {
        detectedError = "Partial curl.";
        feedback = "Curl all the way up to your shoulder!";
        isGoodForm = false;
      }
      state.hitDepthThisRep = false;
      state.formBrokenThisRep = false;
      state.formFaultMsg = "";
      state.formFaultFrames = 0;
    }
  }
  else if (state.phase === "up") {
    state.phaseStableFrames = 0;
  }

  return { reps: state.reps, phase: state.phase, detectedError, feedback, isGoodForm, driverAngle: elbowAngle };
}

// --- 6. LATERAL RAISE LOGIC ---
// Inverted flexion exercise. Angle = shoulder abduction (hip-shoulder-elbow).
// peakAngle = arm raised (LARGE angle). restAngle = arm at side (SMALL angle).
// Phase semantics flip: angle > peakAngle ⇒ "down" (peak position),
// angle < restAngle while in "down" ⇒ count rep.
export function analyzeLateralRaise(pose: NormalizedLandmark[], state: ExerciseState): ExerciseAnalysis {
  const cfg = EXERCISE_CONFIG.LateralRaise;
  const leftShoulder = pose[11], rightShoulder = pose[12];
  const leftElbow = pose[13], rightElbow = pose[14];
  const leftWrist = pose[15], rightWrist = pose[16];
  const leftHip = pose[23], rightHip = pose[24];

  const useLeft = (leftShoulder.visibility ?? 0) > (rightShoulder.visibility ?? 0);
  const shoulder = useLeft ? leftShoulder : rightShoulder;
  const elbow = useLeft ? leftElbow : rightElbow;
  const wrist = useLeft ? leftWrist : rightWrist;
  const hip = useLeft ? leftHip : rightHip;

  if (!isVisible(shoulder) || !isVisible(elbow) || !isVisible(hip) || !isVisible(wrist)) {
    return { reps: state.reps, phase: state.phase, detectedError: "", feedback: "", isGoodForm: true, driverAngle: 0 };
  }
  if (!isTorsoUpright(shoulder, hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "Stand upright for lateral raises", feedback: "Stand upright facing the camera to start counting.", isGoodForm: false, driverAngle: 0 };
  }
  // Lateral raises peak at shoulder height — wrist should never go well above the shoulder.
  // Shoulder press drives wrist clearly overhead; rejecting that here separates the two exercises.
  // 0.08 tolerance in normalized space covers arm-length variation at the peak of a raise.
  if (wrist.y < shoulder.y - 0.08) {
    return { reps: state.reps, phase: state.phase, detectedError: "Wrong exercise", feedback: "Keep your arms at shoulder level — this isn't a shoulder press.", isGoodForm: false, driverAngle: 0 };
  }

  const raiseAngle = calculateAngle(hip, shoulder, elbow);

  let feedback = "";
  let detectedError = "";
  let isGoodForm = true;

  if (raiseAngle > cfg.peakAngle) {
    if (state.phase === "up") {
      state.phaseStableFrames++;
      if (state.phaseStableFrames >= PHASE_DEBOUNCE_FRAMES) {
        state.phase = "down";
        state.hitDepthThisRep = true;
        state.phaseStableFrames = 0;
      }
    } else {
      state.hitDepthThisRep = true;
      state.phaseStableFrames = 0;
    }
  }
  else if (raiseAngle < cfg.restAngle && state.phase === "down") {
    state.phaseStableFrames++;
    if (state.phaseStableFrames >= PHASE_DEBOUNCE_FRAMES) {
      state.phase = "up";
      state.phaseStableFrames = 0;
      if (state.hitDepthThisRep && !state.formBrokenThisRep) {
        state.reps += 1;
      } else if (state.hitDepthThisRep && state.formBrokenThisRep) {
        detectedError = "Didn't count — fix form.";
        feedback = state.formFaultMsg || "Fix your form — that rep didn't count!";
        isGoodForm = false;
      } else {
        detectedError = "Didn't reach shoulder height.";
        feedback = "Raise your arm up to shoulder level!";
        isGoodForm = false;
      }
      state.hitDepthThisRep = false;
      state.formBrokenThisRep = false;
      state.formFaultMsg = "";
      state.formFaultFrames = 0;
    }
  }
  else if (state.phase === "up") {
    state.phaseStableFrames = 0;
  }

  return { reps: state.reps, phase: state.phase, detectedError, feedback, isGoodForm, driverAngle: raiseAngle };
}

// --- 7. TRICEP DIP LOGIC ---
// Sit at edge of a chair/bench, hands on surface, camera to your side.
// The elbow (shoulder→elbow→wrist) flexes as the body lowers and extends on the push-up.
// Discriminators: torso upright (not a push-up) + wrist below shoulder (not a press).
export function analyzeTricepDip(pose: NormalizedLandmark[], state: ExerciseState): ExerciseAnalysis {
  const cfg = EXERCISE_CONFIG.TricepDip;
  const leftShoulder = pose[11], rightShoulder = pose[12];
  const leftElbow    = pose[13], rightElbow    = pose[14];
  const leftWrist    = pose[15], rightWrist    = pose[16];
  const leftHip      = pose[23], rightHip      = pose[24];

  const useLeft = (leftShoulder.visibility ?? 0) > (rightShoulder.visibility ?? 0);
  const shoulder = useLeft ? leftShoulder : rightShoulder;
  const elbow    = useLeft ? leftElbow    : rightElbow;
  const wrist    = useLeft ? leftWrist    : rightWrist;
  const hip      = useLeft ? leftHip      : rightHip;

  if (!isVisible(shoulder) || !isVisible(elbow) || !isVisible(wrist) || !isVisible(hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "", feedback: "", isGoodForm: true, driverAngle: 0 };
  }
  if (!isTorsoUpright(shoulder, hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "Sit upright for dips", feedback: "Sit at the edge of your chair facing sideways.", isGoodForm: false, driverAngle: 0 };
  }
  // Wrist must be below shoulder — hands on surface, body held above.
  // This rejects shoulder press (wrist goes overhead, wrist.y < shoulder.y).
  if (wrist.y <= shoulder.y) {
    return { reps: state.reps, phase: state.phase, detectedError: "Wrong exercise", feedback: "Place your hands on the surface at your sides, not overhead.", isGoodForm: false, driverAngle: 0 };
  }

  const elbowAngle = calculateAngle(shoulder, elbow, wrist);

  // Tell the lifter when an ascent stopped just short of lockout. The rep is
  // correctly not counted; this is the missing half — saying why.
  let feedback = lockoutAdvisory(state, elbowAngle, EXERCISE_CONFIG.TricepDip.depthAngle, EXERCISE_CONFIG.TricepDip.lockoutAngle,
    "Straighten your arms at the top!");
  let detectedError = "";
  let isGoodForm = true;

  if (elbowAngle < cfg.depthAngle) {
    if (state.phase === "up") {
      state.phaseStableFrames++;
      if (state.phaseStableFrames >= PHASE_DEBOUNCE_FRAMES) {
        state.phase = "down";
        state.hitDepthThisRep = true;
        state.phaseStableFrames = 0;
      }
    } else {
      state.hitDepthThisRep = true;
      state.phaseStableFrames = 0;
    }
  }
  else if (elbowAngle > cfg.lockoutAngle && state.phase === "down") {
    state.phaseStableFrames++;
    if (state.phaseStableFrames >= PHASE_DEBOUNCE_FRAMES) {
      state.phase = "up";
      state.phaseStableFrames = 0;
      if (state.hitDepthThisRep && !state.formBrokenThisRep) {
        state.reps += 1;
      } else if (state.hitDepthThisRep && state.formBrokenThisRep) {
        detectedError = "Didn't count — fix form.";
        feedback = state.formFaultMsg || "Fix your form — that rep didn't count!";
        isGoodForm = false;
      } else {
        detectedError = "Not deep enough.";
        feedback = "Lower your body until elbows reach 90°!";
        isGoodForm = false;
      }
      state.hitDepthThisRep = false;
      state.formBrokenThisRep = false;
      state.formFaultMsg = "";
      state.formFaultFrames = 0;
    }
  }
  else if (state.phase === "up") {
    state.phaseStableFrames = 0;
  }

  return { reps: state.reps, phase: state.phase, detectedError, feedback, isGoodForm, driverAngle: elbowAngle };
}

// Exercise → analyzer function lookup (no silent fallback). Lives here rather than
// in the view so node-side tooling (the replay harness) can import it without React.
export const EXERCISE_ANALYZERS: Record<
  string,
  (pose: NormalizedLandmark[], state: ExerciseState) => ExerciseAnalysis
> = {
  Squat: analyzeSquat,
  PushUp: analyzePushUp,
  ShoulderPress: analyzeShoulderPress,
  Lunge: analyzeLunge,
  BicepCurl: analyzeBicepCurl,
  LateralRaise: analyzeLateralRaise,
  TricepDip: analyzeTricepDip,
};

// ─── Skeleton overlay ────────────────────────────────────────────────────────

const SKELETON_CONNECTIONS: [number, number][] = [
  [11, 13], [13, 15], // left arm
  [12, 14], [14, 16], // right arm
  [11, 12],           // shoulders
  [11, 23], [12, 24], // torso sides
  [23, 24],           // hips
  [23, 25], [25, 27], // left leg
  [24, 26], [26, 28], // right leg
];

const KEY_JOINTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];

export function drawPose(
  ctx: CanvasRenderingContext2D,
  landmarks: NormalizedLandmark[],
  hasError: boolean,
  w: number,
  h: number,
): void {
  ctx.clearRect(0, 0, w, h);

  const jointColor = hasError ? '#ef4444' : '#22c55e';
  const boneColor  = hasError ? 'rgba(239,68,68,0.55)' : 'rgba(34,197,94,0.55)';

  ctx.lineWidth = 3;
  ctx.strokeStyle = boneColor;
  for (const [a, b] of SKELETON_CONNECTIONS) {
    const la = landmarks[a];
    const lb = landmarks[b];
    if (!la || !lb) continue;
    if ((la.visibility ?? 1) < MIN_LANDMARK_VISIBILITY || (lb.visibility ?? 1) < MIN_LANDMARK_VISIBILITY) continue;
    ctx.beginPath();
    ctx.moveTo(la.x * w, la.y * h);
    ctx.lineTo(lb.x * w, lb.y * h);
    ctx.stroke();
  }

  for (const i of KEY_JOINTS) {
    const lm = landmarks[i];
    if (!lm || (lm.visibility ?? 1) < MIN_LANDMARK_VISIBILITY) continue;
    ctx.beginPath();
    ctx.arc(lm.x * w, lm.y * h, 6, 0, 2 * Math.PI);
    ctx.fillStyle = jointColor;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.stroke();
  }
}
