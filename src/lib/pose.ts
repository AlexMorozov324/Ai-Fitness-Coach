import { FilesetResolver, PoseLandmarker, type NormalizedLandmark } from "@mediapipe/tasks-vision";

// --- Universal Tracking State ---
export type ExerciseAnalysis = {
  reps: number;
  phase: "up" | "down";
  detectedError: string;
  feedback: string;
  isGoodForm: boolean;
};

export type ExerciseState = {
  reps: number;
  phase: "up" | "down";
  cueText: string;
  cueUntilMs: number;
  warnedNoLockoutAtMs: number;
  hitDepthThisRep: boolean;
};

export function createExerciseState(): ExerciseState {
  return {
    reps: 0,
    phase: "up",
    cueText: "",
    cueUntilMs: 0,
    warnedNoLockoutAtMs: 0,
    hitDepthThisRep: false,
  };
}

// --- MediaPipe Initialization ---
type PoseRuntime = {
  landmarker: PoseLandmarker;
};

let runtimePromise: Promise<PoseRuntime> | null = null;

export async function getPoseRuntime(): Promise<PoseRuntime> {
  if (runtimePromise) return runtimePromise;

  runtimePromise = (async () => {
    const vision = await FilesetResolver.forVisionTasks(
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm"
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

  return runtimePromise;
}

// --- Math Helpers ---
function calculateAngle(a: NormalizedLandmark, b: NormalizedLandmark, c: NormalizedLandmark): number {
  const radians = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(a.y - b.y, a.x - b.x);
  let angle = Math.abs((radians * 180.0) / Math.PI);
  if (angle > 180.0) angle = 360 - angle;
  return angle;
}

// --- 1. SQUAT LOGIC ---
export function analyzeSquat(pose: NormalizedLandmark[], state: ExerciseState): ExerciseAnalysis {
  const leftHip = pose[23], rightHip = pose[24];
  const leftKnee = pose[25], rightKnee = pose[26];
  const leftAnkle = pose[27], rightAnkle = pose[28];
  const leftShoulder = pose[11], rightShoulder = pose[12];

  // Use the side that is more visible (higher confidence/presence)
  const useLeft = leftHip.visibility! > rightHip.visibility!;
  const hip = useLeft ? leftHip : rightHip;
  const knee = useLeft ? leftKnee : rightKnee;
  const ankle = useLeft ? leftAnkle : rightAnkle;
  const shoulder = useLeft ? leftShoulder : rightShoulder;

  const kneeAngle = calculateAngle(hip, knee, ankle);
  const hipAngle = calculateAngle(shoulder, hip, knee);

  let feedback = "";
  let detectedError = "";
  let isGoodForm = true;

  // Rep counting logic
  if (kneeAngle < 110) {
    state.phase = "down";
    state.hitDepthThisRep = true;
  }
  
  if (kneeAngle > 160 && state.phase === "down") {
    state.phase = "up";
    if (state.hitDepthThisRep) {
      state.reps += 1;
      state.hitDepthThisRep = false; // Reset for next rep
    } else {
      detectedError = "Half rep detected.";
      feedback = "Go deeper!";
      isGoodForm = false;
    }
  }

  // Form check: leaning too far forward
  if (hipAngle < 60 && state.phase === "down") {
    detectedError = "Leaning forward";
    feedback = "Keep your chest up.";
    isGoodForm = false;
  }

  return { reps: state.reps, phase: state.phase, detectedError, feedback, isGoodForm };
}

// --- 2. PUSHUP LOGIC ---
export function analyzePushUp(pose: NormalizedLandmark[], state: ExerciseState): ExerciseAnalysis {
  const leftShoulder = pose[11], rightShoulder = pose[12];
  const leftElbow = pose[13], rightElbow = pose[14];
  const leftWrist = pose[15], rightWrist = pose[16];

  const useLeft = leftShoulder.visibility! > rightShoulder.visibility!;
  const shoulder = useLeft ? leftShoulder : rightShoulder;
  const elbow = useLeft ? leftElbow : rightElbow;
  const wrist = useLeft ? leftWrist : rightWrist;

  const elbowAngle = calculateAngle(shoulder, elbow, wrist);

  let feedback = "";
  let detectedError = "";
  let isGoodForm = true;

  // Rep counting logic
  if (elbowAngle < 90) {
    state.phase = "down";
    state.hitDepthThisRep = true;
  }

  if (elbowAngle > 160 && state.phase === "down") {
    state.phase = "up";
    if (state.hitDepthThisRep) {
      state.reps += 1;
      state.hitDepthThisRep = false;
    } else {
      detectedError = "Half rep detected.";
      feedback = "Chest to the floor!";
      isGoodForm = false;
    }
  }

  return { reps: state.reps, phase: state.phase, detectedError, feedback, isGoodForm };
}

// --- 3. SHOULDER PRESS LOGIC ---
export function analyzeShoulderPress(pose: NormalizedLandmark[], state: ExerciseState): ExerciseAnalysis {
  const leftHip = pose[23], rightHip = pose[24];
  const leftShoulder = pose[11], rightShoulder = pose[12];
  const leftElbow = pose[13], rightElbow = pose[14];
  const leftWrist = pose[15], rightWrist = pose[16];

  const useLeft = leftShoulder.visibility! > rightShoulder.visibility!;
  const shoulder = useLeft ? leftShoulder : rightShoulder;
  const elbow = useLeft ? leftElbow : rightElbow;
  const wrist = useLeft ? leftWrist : rightWrist;

  const elbowAngle = calculateAngle(shoulder, elbow, wrist);
  
  let feedback = "";
  let detectedError = "";
  let isGoodForm = true;

  // In a shoulder press, "down" means hands are near shoulders, "up" means arms locked out
  if (elbowAngle < 90 && wrist.y > shoulder.y - 0.1) { // Wrist is low
    state.phase = "down";
    state.hitDepthThisRep = true;
  }

  if (elbowAngle > 155 && wrist.y < shoulder.y - 0.2 && state.phase === "down") {
    state.phase = "up";
    if (state.hitDepthThisRep) {
      state.reps += 1;
      state.hitDepthThisRep = false;
    } else {
      detectedError = "No lockout.";
      feedback = "Lock out your elbows at the top!";
      isGoodForm = false;
    }
  }

  return { reps: state.reps, phase: state.phase, detectedError, feedback, isGoodForm };
}