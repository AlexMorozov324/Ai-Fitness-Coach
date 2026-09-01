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
  // Calibrated 2026-09-01 from lunge-good/-bad fixtures. Good reps bottomed out at
  // 61-77 deg, deliberately shallow ones at 104-126 - no overlap. 95 sits in that gap
  // with room on both sides; 80 is below every good rep, so the advisory stays quiet
  // on real depth. The old 130 counted every shallow rep in the bad set.
  Lunge:         { depthAngle: 95, lockoutAngle: 155, advisoryDepthAngle: 80 },
  BicepCurl:     { peakAngle: 60,   restAngle: 150 },
  LateralRaise:  { peakAngle: 75,   restAngle: 30 },
  // advisoryDepthAngle calibrated 2026-09-01 from tricepdip-set1: the strong reps
  // bottomed at 70-87 deg, the shallow ones at 92-94. 90 coaches the shallow pair
  // without blocking them — the 100 deg counting gate is deliberately looser.
  TricepDip:     { depthAngle: 100, lockoutAngle: 150, advisoryDepthAngle: 90 },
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
  backKneeNearFloorThisRep: boolean; // Lunge: back knee got within the floor gate during this rep
  elbowDriftBaseline: number[]; // per-arm resting elbow drift (deg), [left, right] — self-calibrating
  peakProgressSinceRest: number; // flexion exercises: how far towards the peak gate this attempt got (1 = reached it)
  hipTopY: number;             // TricepDip: hip height at the top of the current rep
  bodyLoweredThisRep: boolean; // TricepDip: the hips actually travelled down during this rep
  peakSinceDepth: number;      // highest driver angle since the last time we were below depth — powers the near-miss lockout cue
  troughSinceLockout: number;  // lowest driver angle since the last time we were above lockout — powers the never-reached-depth cue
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
    backKneeNearFloorThisRep: false,
    elbowDriftBaseline: [Infinity, Infinity],
    peakProgressSinceRest: 0,
    hipTopY: Infinity,
    bodyLoweredThisRep: false,
    peakSinceDepth: 0,
    troughSinceLockout: Infinity,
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

/**
 * The lifter is doing a different movement altogether. Latches the rep as broken as
 * well as pausing this frame — an early return ALONE leaves the phase machine
 * untouched, so the offending frames are merely invisible and the rep still completes
 * on the way back down. That is how a shoulder press scored full lateral-raise reps:
 * up past the raise gate, overhead (skipped), and back down to count.
 */
function wrongExercise(state: ExerciseState, cue: string, reject: string): ExerciseAnalysis {
  latchFormFault(state, reject);
  return {
    reps: state.reps, phase: state.phase, detectedError: "Wrong exercise",
    feedback: cue, isGoodForm: false, driverAngle: 0,
  };
}

/**
 * The lifter is not in position at all (stood up, lay down, wandered off). Voids the
 * attempt in progress instead of merely skipping the frame: skipping leaves the phase
 * machine parked mid-rep, so standing up and sitting back down later completes a rep
 * across the gap. Nothing is "wrong" here, so no fault is latched — the attempt simply
 * never happened.
 */
function voidAttempt(state: ExerciseState) {
  state.phase = "up";
  state.hitDepthThisRep = false;
  state.bodyLoweredThisRep = false;
  state.phaseStableFrames = 0;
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

// How far apart the two arms must be before it reads as pressing one at a time rather
// than the ordinary left/right asynchrony at the top of a clean rep.
const ARM_IMBALANCE_DEGREES = 30;

// Curl cheat gate: how far the upper arm may swing away from its own resting angle
// before the rep is thrown out. Calibrated 2026-09-01 from bicepcurl-set1-good/-bad:
// every clean rep peaked at 3-8 deg of drift, while swung reps ran 13-96 deg. 20 sits
// in that gap with 12 deg of headroom over the worst good rep. Measured against a
// per-arm baseline, not vertical, because camera angle and build leave a resting arm
// several degrees off plumb (11 deg on the right in that fixture, 2 deg on the left).
const CURL_ELBOW_DRIFT_MARGIN = 20;

// Hand/elbow alignment gate: how far the wrist may sit off its own elbow's vertical
// line, as a fraction of that arm's upper-arm length (a ratio, so it does not change
// with how far the lifter stands from the camera). Judged per arm, independently.
// Calibrated 2026-09-01 from the same fixtures, per rep attempt: every clean rep stayed
// within 0.20, every bad one reached 0.34-1.01. 0.30 sits in that gap — 50% above the
// worst good rep, below the mildest bad one — biased towards the bad end so an honest
// rep is never thrown out, the same way the squat lean margin was set.
const CURL_HAND_ALIGNMENT_RATIO = 0.30;

// The alignment check reads a LEFT/RIGHT offset, which only means anything from the
// front: filmed side-on the two shoulders collapse onto each other and the forearm
// sweeps through the camera's X axis on every honest rep. Same shoulderWidth/torso
// ratio the squat uses to spot a side view, but a looser gate — the curl fixtures were
// filmed three-quarters on at 0.43-0.50, and a true side view sits far below 0.30.
const CURL_FRONT_VIEW_MIN_RATIO = 0.30;

// A flexion attempt that got at least this far towards the peak gate was a real try at
// a rep and deserves to be told why it didn't count. Below it the lifter is resetting
// between reps or fidgeting, and silence is right.
const PARTIAL_REP_ATTEMPT_FRACTION = 0.5;
// ...and it is judged once they come back down to here, i.e. back at rest.
const PARTIAL_REP_REST_FRACTION = 0.25;

/**
 * Partial-rep advisory (flexion exercises — curl, lateral raise).
 *
 * The mirror of lockoutAdvisory below. When the lifter starts the movement but turns
 * around before the peak gate, the phase machine never leaves "up", so the rest
 * transition that holds every "didn't count" message never runs and the lifter hears
 * NOTHING — for a whole set. Rejecting the rep silently is the half of the job that
 * looks finished and isn't.
 *
 * Call once per frame with `progress`: how far into the movement they are as a fraction
 * of the peak gate (1 = reached it), so each exercise maps its own geometry — the curl
 * counts down from an extended arm, the raise counts up from one at rest. Returns "" when
 * there is nothing to say.
 */
function partialRepAdvisory(state: ExerciseState, progress: number, msg: string): string {
  // Past the peak gate the normal rep path owns this rep — drop the high-water mark, or
  // it would still be standing at the top of the descent and fire on every good rep.
  if (state.phase !== "up") {
    state.peakProgressSinceRest = 0;
    return "";
  }
  state.peakProgressSinceRest = Math.max(state.peakProgressSinceRest, progress);
  if (progress > PARTIAL_REP_REST_FRACTION) return ""; // still moving

  const attempted = state.peakProgressSinceRest >= PARTIAL_REP_ATTEMPT_FRACTION;
  state.peakProgressSinceRest = 0;
  return attempted ? msg : "";
}

// A lateral raise tops out around shoulder height; a press drives the wrists well
// overhead. Calibrated 2026-09-01: clean raises peaked 0.088 above the shoulder in
// normalized space, presses reached 0.25. 0.15 sits between — the old 0.08 was inside
// the range of an honest raise and called one out as the wrong exercise.
const LATERAL_RAISE_OVERHEAD_MARGIN = 0.15;

// A dip lowers the whole body; bending the arms while sitting still traces the same
// elbow angle. The hips must travel down by this fraction of the lifter's torso length
// (a ratio, so it holds at any camera distance). Calibrated 2026-09-01 from
// tricepdip-set1: every real dip descended 0.22-0.43 of a torso, while arm-only
// movements — including an arm folded flat at 3 deg that scored a rep — managed 0.02.
const DIP_MIN_HIP_DESCENT_RATIO = 0.15;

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

// How far above the depth gate still reads as a genuine attempt. A descent that stalls
// inside this band gets told why it did not count; one that barely bent at all was never
// an attempt and stays silent.
const DEPTH_NEAR_MISS_DEGREES = 40;

// Mirror image of lockoutAdvisory, at the BOTTOM of the rep. A lifter who never reaches
// the depth gate never completes a phase cycle, so the rejection branch never runs and
// the rep fails in total silence — eight shallow lunges in a row and not a word. Call
// once per frame with the driver angle; fires when they come back up to lockout having
// stalled short of depth. Returns "" when there is nothing to say.
function depthAdvisory(
  state: ExerciseState,
  angle: number,
  depthAngle: number,
  lockoutAngle: number,
  cue: string,
): string {
  if (angle <= lockoutAngle) {
    if (angle < state.troughSinceLockout) state.troughSinceLockout = angle;
    return "";
  }
  const nearMiss =
    state.troughSinceLockout > depthAngle &&
    state.troughSinceLockout <= depthAngle + DEPTH_NEAR_MISS_DEGREES;
  state.troughSinceLockout = Infinity;
  return nearMiss ? cue : "";
}

// How close the back knee must come to the floor, measured in shin lengths, before a
// lunge counts as a real one. Calibrated 2026-09-01: good reps came within 0.08-0.21 of
// the floor, deliberately shallow ones stayed at 0.59-0.82. 0.40 splits that gap.
const LUNGE_FLOOR_RATIO = 0.4;

// How far the back knee sits above the floor, as a fraction of that leg's shin length.
// "The floor" is not a landmark, so the lower ankle stands in for it: the front foot is
// flat while the back heel is lifted, which makes max(ankle.y) track the ground. Dividing
// by shin length makes the result scale-free, so it survives the lifter standing nearer
// or further from the camera. The ankle sits slightly above true floor level, so the
// threshold above is calibrated from real reps rather than derived from geometry.
// Returns NaN when the shin has no length to divide by (landmarks collapsed on top of
// each other), which every comparison below treats as "no opinion".
function backKneeFloorRatio(
  leftKnee: NormalizedLandmark, rightKnee: NormalizedLandmark,
  leftAnkle: NormalizedLandmark, rightAnkle: NormalizedLandmark,
): number {
  // The back knee is the one lower on screen — y grows downward.
  const backLeft = leftKnee.y > rightKnee.y;
  const knee = backLeft ? leftKnee : rightKnee;
  const ankle = backLeft ? leftAnkle : rightAnkle;
  const shin = Math.hypot(knee.x - ankle.x, knee.y - ankle.y);
  if (shin === 0) return NaN;
  return (Math.max(leftAnkle.y, rightAnkle.y) - knee.y) / shin;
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

type ArmAngleFn = (
  s: NormalizedLandmark, e: NormalizedLandmark, w: NormalizedLandmark, h: NormalizedLandmark,
) => number;

/**
 * The arms we can actually see, shoulder/elbow/wrist/hip apiece.
 *
 * Two-armed exercises are judged on BOTH arms. Picking whichever arm the model tracked
 * better let a single-arm rep score a full count, and the pick was recomputed from a
 * noisy visibility score every frame, so it could flip mid-rep and jump the driver
 * angle between two arms. An arm below the visibility floor is dropped instead — a
 * side-on camera degrades to the one arm we have rather than counting nothing.
 */
function trackedArms(pose: NormalizedLandmark[]) {
  return [
    { side: 0, s: pose[11], e: pose[13], w: pose[15], h: pose[23] },
    { side: 1, s: pose[12], e: pose[14], w: pose[16], h: pose[24] },
  ].filter((a) => isVisible(a.s) && isVisible(a.e) && isVisible(a.w));
}

/** Per-arm joint angle, one entry per tracked arm. Empty ⇒ nothing to judge. */
function armAngles(
  pose: NormalizedLandmark[],
  angleOf: ArmAngleFn,
): { angles: number[]; bothTracked: boolean } {
  const arms = trackedArms(pose);
  return {
    angles: arms.map((a) => angleOf(a.s, a.e, a.w, a.h)),
    bothTracked: arms.length === 2,
  };
}

/**
 * True when EVERY arm we can see has its wrist above its shoulder (by `margin` in
 * normalized space). Used by the "wrong exercise" gates — one raised arm must not
 * trip them while the other still hangs at rest.
 */
function allWristsAbove(pose: NormalizedLandmark[], margin = 0): boolean {
  const arms = trackedArms(pose);
  return arms.length > 0 && arms.every((a) => a.w.y < a.s.y - margin);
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

  // A press is two arms. Picking the better-tracked one and ignoring the other let a
  // single-arm lockout score a full rep, so both arms are tracked independently and
  // every gate runs off the one that is lagging behind.
  const leftTracked = isVisible(leftShoulder) && isVisible(leftElbow) && isVisible(leftWrist);
  const rightTracked = isVisible(rightShoulder) && isVisible(rightElbow) && isVisible(rightWrist);
  const { angles, bothTracked } = armAngles(pose, (s, e, w) => calculateAngle(s, e, w));

  const useLeft = (leftShoulder.visibility ?? 0) > (rightShoulder.visibility ?? 0);
  const shoulder = useLeft ? leftShoulder : rightShoulder;
  const hip = useLeft ? leftHip : rightHip;

  if (angles.length === 0 || !isVisible(hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "", feedback: "", isGoodForm: true, driverAngle: 0 };
  }
  if (!isTorsoUpright(shoulder, hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "Stand upright for shoulder press", feedback: "Stand or sit upright facing the camera.", isGoodForm: false, driverAngle: 0 };
  }

  // Filmed from the side the far arm drops out, and the one arm left is both all we
  // have and all we can fairly judge — armAngles has already dropped it by then.
  const elbowAngle = Math.min(...angles);

  // Track whether the wrists passed above shoulder height during this rep.
  // wrist.y < shoulder.y in normalized coords (y increases downward) means overhead.
  // Only a true press drives a wrist overhead; bicep curls never do.
  const leftOverhead = leftTracked && leftWrist.y < leftShoulder.y;
  const rightOverhead = rightTracked && rightWrist.y < rightShoulder.y;
  if (bothTracked ? leftOverhead && rightOverhead : leftOverhead || rightOverhead) {
    state.hitOverheadThisRep = true;
  }

  // Tell the lifter when an ascent stopped just short of lockout. The rep is
  // correctly not counted; this is the missing half — saying why.
  let feedback = lockoutAdvisory(state, elbowAngle, EXERCISE_CONFIG.ShoulderPress.depthAngle, EXERCISE_CONFIG.ShoulderPress.lockoutAngle,
    "Lock your elbows out overhead!");
  // One arm locked out while the other stayed down. The rep correctly does not count —
  // say so, or it is the same silent non-count the lockout cue above exists to fix.
  if (bothTracked && Math.max(...angles) > cfg.lockoutAngle
    && Math.max(...angles) - elbowAngle >= ARM_IMBALANCE_DEGREES) {
    feedback = "Press both arms up together!";
  }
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

  // A lunge is two legs. Following only the better-tracked one let the BACK knee
  // straighten mid-lunge — front knee still bent at 80° — and cross the lockout gate,
  // scoring a rep the lifter never stood up for. Both knees are tracked now and every
  // gate runs off whichever one is still bent.
  const leftTracked = isVisible(leftHip) && isVisible(leftKnee) && isVisible(leftAnkle);
  const rightTracked = isVisible(rightHip) && isVisible(rightKnee) && isVisible(rightAnkle);
  const bothTracked = leftTracked && rightTracked;

  const useLeft = (leftKnee.visibility ?? 0) > (rightKnee.visibility ?? 0);
  const shoulder = useLeft ? leftShoulder : rightShoulder;
  const hip = useLeft ? leftHip : rightHip;
  const knee = useLeft ? leftKnee : rightKnee;

  if ((!leftTracked && !rightTracked) || !isVisible(shoulder)) {
    return { reps: state.reps, phase: state.phase, detectedError: "", feedback: "", isGoodForm: true, driverAngle: 0 };
  }
  if (!isTorsoUpright(shoulder, hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "Stand upright for lunges", feedback: "Stand up straight facing sideways to start counting.", isGoodForm: false, driverAngle: 0 };
  }

  // Infinity for an untracked leg makes the min fall through to the leg we can actually
  // see: filmed side-on the far leg can drop below the visibility floor, and one leg is
  // then both all we have and all we can fairly judge.
  const leftKneeAngle = leftTracked ? calculateAngle(leftHip, leftKnee, leftAnkle) : Infinity;
  const rightKneeAngle = rightTracked ? calculateAngle(rightHip, rightKnee, rightAnkle) : Infinity;
  const kneeAngle = Math.min(leftKneeAngle, rightKneeAngle);
  const torsoAngle = calculateAngle(shoulder, hip, knee);

  // Tell the lifter when an ascent stopped just short of lockout. The rep is
  // correctly not counted; this is the missing half — saying why.
  let feedback = lockoutAdvisory(state, kneeAngle, cfg.depthAngle, cfg.lockoutAngle,
    "Stand all the way up to finish the rep!");
  // A descent that stalls above the depth gate never completes a phase cycle, so without
  // this it would not count and would not say why.
  if (!feedback) {
    feedback = depthAdvisory(state, kneeAngle, cfg.depthAngle, cfg.lockoutAngle,
      "Not deep enough — bend your front knee more!");
  }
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

  // How close the back knee came to the floor. Needs both legs — filmed side-on the far
  // leg can drop out, and then this stays NaN and simply has no opinion.
  const floorRatio = bothTracked
    ? backKneeFloorRatio(leftKnee, rightKnee, leftAnkle, rightAnkle)
    : NaN;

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
    // Strict-form advisory tracking — independent of the counting gate.
    if (kneeAngle < cfg.advisoryDepthAngle) {
      state.hitAdvisoryDepthThisRep = true;
    }
    if (floorRatio < LUNGE_FLOOR_RATIO) {
      state.backKneeNearFloorThisRep = true;
    }
  }
  else if (kneeAngle > cfg.lockoutAngle && state.phase === "down") {
    state.phaseStableFrames++;
    if (state.phaseStableFrames >= PHASE_DEBOUNCE_FRAMES) {
      state.phase = "up";
      state.phaseStableFrames = 0;
      if (state.hitDepthThisRep && !state.formBrokenThisRep) {
        state.reps += 1;
        // Counted, but short of strict depth — coach without blocking. The floor cue is
        // preferred when we measured it, because it names what the lifter can see.
        if (!state.backKneeNearFloorThisRep && bothTracked) {
          feedback = "Drop your back knee closer to the floor!";
        } else if (!state.hitAdvisoryDepthThisRep) {
          feedback = "Go deeper for full ROM!";
        }
      } else if (state.hitDepthThisRep && state.formBrokenThisRep) {
        detectedError = "Didn't count — fix form.";
        feedback = state.formFaultMsg || "Fix your form — that rep didn't count!";
        isGoodForm = false;
      } else {
        // The gate is the front knee angle, so the cue names the front knee. The back
        // knee gets its own message above, where it is actually measured.
        detectedError = "Not deep enough.";
        feedback = "Bend your front knee deeper!";
        isGoodForm = false;
      }
      state.hitDepthThisRep = false;
      state.hitAdvisoryDepthThisRep = false;
      state.backKneeNearFloorThisRep = false;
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
  // A curl is two arms. Both are measured; each end of the rep runs off the arm that
  // is lagging, so curling one arm alone no longer scores a full rep.
  const { angles, bothTracked } = armAngles(pose, (s, e, w) => calculateAngle(s, e, w));
  const torsoSide = (pose[11].visibility ?? 0) > (pose[12].visibility ?? 0) ? 0 : 1;
  const shoulder = pose[11 + torsoSide], hip = pose[23 + torsoSide];

  if (angles.length === 0 || !isVisible(hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "", feedback: "", isGoodForm: true, driverAngle: 0 };
  }
  if (!isTorsoUpright(shoulder, hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "Stand upright for curls", feedback: "Stand upright facing the camera to start counting.", isGoodForm: false, driverAngle: 0 };
  }
  // At "up" (rest/extended) phase the arms should hang below the shoulders.
  // If they are all well above shoulder height at rest it's a press starting position,
  // not a curl. Tolerance 0.08 in normalized space covers natural arm-length variation.
  if (state.phase === "up" && allWristsAbove(pose, 0.08)) {
    return wrongExercise(state,
      "Start with your arms hanging straight down at your sides.",
      "Start with your arms down at your sides, then curl up. Rep didn't count!");
  }

  const lagging = Math.max(...angles);  // least-curled arm — gates the peak, drives the overlay
  const leading = Math.min(...angles);  // most-curled arm — gates the return to rest

  // One arm curled while the other stayed down. The rep correctly does not count —
  // say so, or it is a silent non-count the lifter cannot explain.
  let feedback = bothTracked && leading < cfg.peakAngle && lagging - leading >= ARM_IMBALANCE_DEGREES
    ? "Curl both arms together!"
    : "";
  let detectedError = "";
  let isGoodForm = true;

  // --- Form checks. Both feed ONE confirmFormFault call: the debounce is a single
  // frame counter, so calling it twice per frame would have each check reset the
  // other's streak and neither would ever confirm. ---
  let swung = false;
  let unaligned = false;

  const shoulderWidth = Math.abs(pose[11].x - pose[12].x);
  const torsoLength = Math.hypot(shoulder.x - hip.x, shoulder.y - hip.y);
  const frontView = isVisible(pose[11]) && isVisible(pose[12]) && torsoLength > 0.01
    && shoulderWidth / torsoLength >= CURL_FRONT_VIEW_MIN_RATIO;

  for (const { side, s, e, w } of trackedArms(pose)) {
    // Elbow drift — the swing cheat. A clean curl pivots at the elbow with the upper
    // arm hanging still; heaving the elbows forward and up moves the weight with the
    // shoulders instead, and the elbow ANGLE alone cannot see it (a swung rep traces
    // the same 180 deg to 5 deg as a strict one). Each arm is judged against its own
    // running resting minimum, so this calibrates itself to the camera and the lifter.
    const drift = Math.abs(Math.atan2(e.x - s.x, e.y - s.y) * 180 / Math.PI);
    state.elbowDriftBaseline[side] = Math.min(state.elbowDriftBaseline[side], drift);
    if (drift - state.elbowDriftBaseline[side] >= CURL_ELBOW_DRIFT_MARGIN) swung = true;

    // Hand/elbow alignment, per arm and independent of the other: the hand should stay
    // stacked on its elbow's vertical line all the way up. Scaled by that arm's own
    // upper-arm length so it reads the same at any distance from the camera.
    const upperArm = Math.hypot(e.x - s.x, e.y - s.y);
    if (frontView && upperArm > 0.01
      && Math.abs(w.x - e.x) / upperArm >= CURL_HAND_ALIGNMENT_RATIO) {
      unaligned = true;
    }
  }

  // Same silent partial as the raise, counting down from an extended arm instead of up.
  if (!feedback) {
    feedback = partialRepAdvisory(state, (cfg.restAngle - lagging) / (cfg.restAngle - cfg.peakAngle),
      "Curl all the way up to your shoulder!");
  }

  const fault = swung
    ? { err: "Elbows swinging", cue: "Pin your elbows to your sides — curl, don't swing.",
        reject: "Elbows swung out — that rep didn't count!" }
    : unaligned
    ? { err: "Hand out of line with elbow", cue: "Keep each hand stacked over its elbow.",
        reject: "Hand drifted off the elbow line — that rep didn't count!" }
    : null;

  if (fault && confirmFormFault(state, true)) {
    detectedError = fault.err;
    feedback = fault.cue;
    isGoodForm = false;
    latchFormFault(state, fault.reject);
  } else if (!fault) {
    confirmFormFault(state, false); // a clean frame breaks the streak
  }

  // "down" phase = peak (BOTH arms curled, small angle)
  if (lagging < cfg.peakAngle) {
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
  // "up" phase = rest (BOTH arms extended, large angle) → count rep on transition
  else if (leading > cfg.restAngle && state.phase === "down") {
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

  return { reps: state.reps, phase: state.phase, detectedError, feedback, isGoodForm, driverAngle: lagging };
}

// --- 6. LATERAL RAISE LOGIC ---
// Inverted flexion exercise. Angle = shoulder abduction (hip-shoulder-elbow).
// peakAngle = arm raised (LARGE angle). restAngle = arm at side (SMALL angle).
// Phase semantics flip: angle > peakAngle ⇒ "down" (peak position),
// angle < restAngle while in "down" ⇒ count rep.
export function analyzeLateralRaise(pose: NormalizedLandmark[], state: ExerciseState): ExerciseAnalysis {
  const cfg = EXERCISE_CONFIG.LateralRaise;
  // Both arms, same reason as the curl: one raised arm is half a rep, not a rep.
  const { angles, bothTracked } = armAngles(pose, (s, e, _w, h) => calculateAngle(h, s, e));
  const torsoSide = (pose[11].visibility ?? 0) > (pose[12].visibility ?? 0) ? 0 : 1;
  const shoulder = pose[11 + torsoSide], hip = pose[23 + torsoSide];

  if (angles.length === 0 || !isVisible(hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "", feedback: "", isGoodForm: true, driverAngle: 0 };
  }
  if (!isTorsoUpright(shoulder, hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "Stand upright for lateral raises", feedback: "Stand upright facing the camera to start counting.", isGoodForm: false, driverAngle: 0 };
  }
  // Lateral raises peak at shoulder height — wrists should never go well above the shoulders.
  // Shoulder press drives wrists clearly overhead; rejecting that here separates the two exercises.
  // 0.08 tolerance in normalized space covers arm-length variation at the peak of a raise.
  if (allWristsAbove(pose, LATERAL_RAISE_OVERHEAD_MARGIN)) {
    return wrongExercise(state,
      "Arms out to the sides — stop level with your shoulders.",
      "That went too high — lift out to the sides, no higher than your shoulders. Rep didn't count!");
  }

  // Peak is the LARGE angle here, so the lagging arm is the LOWER one.
  const lagging = Math.min(...angles);
  const leading = Math.max(...angles);

  // Turned around below shoulder height: the rep correctly does not count, and without
  // this the whole set goes by in silence.
  let feedback = partialRepAdvisory(state, lagging / cfg.peakAngle,
    "Not high enough — lift out to the sides until your arms are level with your shoulders!");
  if (bothTracked && leading > cfg.peakAngle && leading - lagging >= ARM_IMBALANCE_DEGREES) {
    feedback = "Raise both arms together!";
  }
  let detectedError = "";
  let isGoodForm = true;

  if (lagging > cfg.peakAngle) {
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
  else if (leading < cfg.restAngle && state.phase === "down") {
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
        feedback = "Lift out to the sides until your arms are level with your shoulders!";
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

  return { reps: state.reps, phase: state.phase, detectedError, feedback, isGoodForm, driverAngle: lagging };
}

// --- 7. TRICEP DIP LOGIC ---
// Sit at edge of a chair/bench, hands on surface, camera to your side.
// The elbow (shoulder→elbow→wrist) flexes as the body lowers and extends on the push-up.
// Discriminators: torso upright (not a push-up) + wrist below shoulder (not a press).
export function analyzeTricepDip(pose: NormalizedLandmark[], state: ExerciseState): ExerciseAnalysis {
  const cfg = EXERCISE_CONFIG.TricepDip;
  // Filmed from the side, so the far arm is usually occluded and we fall back to the
  // near one. Reducing over the tracked arms — rather than re-picking a side from a
  // noisy visibility score every frame — stops the driver angle hopping arms mid-rep.
  const { angles } = armAngles(pose, (s, e, w) => calculateAngle(s, e, w));
  const torsoSide = (pose[11].visibility ?? 0) > (pose[12].visibility ?? 0) ? 0 : 1;
  const shoulder = pose[11 + torsoSide], hip = pose[23 + torsoSide];

  if (angles.length === 0 || !isVisible(hip)) {
    return { reps: state.reps, phase: state.phase, detectedError: "", feedback: "", isGoodForm: true, driverAngle: 0 };
  }
  if (!isTorsoUpright(shoulder, hip)) {
    voidAttempt(state);
    return { reps: state.reps, phase: state.phase, detectedError: "Sit upright for dips", feedback: "Sit at the edge of your chair facing sideways.", isGoodForm: false, driverAngle: 0 };
  }
  // Wrists must be below the shoulders — hands on surface, body held above.
  // This rejects shoulder press (wrists go overhead, wrist.y < shoulder.y).
  if (allWristsAbove(pose)) {
    return wrongExercise(state,
      "Hands flat on the bench beside your hips, fingers pointing forward.",
      "Keep your hands on the bench beside your hips. Rep didn't count!");
  }

  // The more-bent arm, exactly as the press does: depth needs one arm past the gate,
  // lockout needs every tracked arm straight.
  const elbowAngle = Math.min(...angles);

  // Did the body actually go anywhere? Measured against the top of THIS rep, so a
  // lifter who stands up and sits down again cannot bank the height difference.
  const torsoLength = Math.hypot(shoulder.x - hip.x, shoulder.y - hip.y);
  // Re-baseline while parked at the top, and only in the "up" phase — on the frame that
  // completes a rep the phase is still "down", so the rep keeps the descent it earned.
  // Without the reset, sitting back down between reps banked a descent that pre-paid
  // for the next one, and an arm folded flat in the lap counted as a dip.
  if (elbowAngle > cfg.lockoutAngle && state.phase === "up") {
    state.hipTopY = hip.y;
    state.bodyLoweredThisRep = false;
  }
  if (torsoLength > 0.01 && hip.y - state.hipTopY >= DIP_MIN_HIP_DESCENT_RATIO * torsoLength) {
    state.bodyLoweredThisRep = true;
  }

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
    if (elbowAngle < cfg.advisoryDepthAngle) {
      state.hitAdvisoryDepthThisRep = true;
    }
  }
  else if (elbowAngle > cfg.lockoutAngle && state.phase === "down") {
    state.phaseStableFrames++;
    if (state.phaseStableFrames >= PHASE_DEBOUNCE_FRAMES) {
      state.phase = "up";
      state.phaseStableFrames = 0;
      if (state.hitDepthThisRep && state.bodyLoweredThisRep && !state.formBrokenThisRep) {
        state.reps += 1;
        if (!state.hitAdvisoryDepthThisRep) {
          // Counted, but didn't reach strict-form depth — coach without blocking.
          feedback = "Go deeper — elbows to 90°!";
        }
      } else if (state.hitDepthThisRep && state.formBrokenThisRep) {
        detectedError = "Didn't count — fix form.";
        feedback = state.formFaultMsg || "Fix your form — that rep didn't count!";
        isGoodForm = false;
      } else if (state.hitDepthThisRep && !state.bodyLoweredThisRep) {
        detectedError = "Body stayed put.";
        feedback = "Lower your whole body toward the floor — don't just bend your arms.";
        isGoodForm = false;
      } else {
        detectedError = "Not deep enough.";
        feedback = "Lower your body until elbows reach 90°!";
        isGoodForm = false;
      }
      state.hitDepthThisRep = false;
      state.hitAdvisoryDepthThisRep = false;
      state.bodyLoweredThisRep = false;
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
