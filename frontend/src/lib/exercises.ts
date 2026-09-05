// The frontend's exercise registry — the seven exercises the camera can track,
// plus everything the UI needs to render one. Mirrors backend/src/services/
// exercises.ts; rep-counting thresholds live in pose.ts, next to the analyzers
// they calibrate.
export const EXERCISE_NAMES = [
  "Squat",
  "PushUp",
  "ShoulderPress",
  "Lunge",
  "BicepCurl",
  "LateralRaise",
  "TricepDip",
] as const;

export type ExerciseName = (typeof EXERCISE_NAMES)[number];

/** Chart/badge colour per exercise. */
const EXERCISE_COLORS: Record<string, string> = {
  Squat: "#60a5fa",
  PushUp: "#34d399",
  ShoulderPress: "#f472b6",
  Lunge: "#fb923c",
  BicepCurl: "#a78bfa",
  LateralRaise: "#facc15",
  TricepDip: "#2dd4bf",
};

const FALLBACK_COLOR = "#60a5fa";

export const colorFor = (exercise: string): string => EXERCISE_COLORS[exercise] ?? FALLBACK_COLOR;

/** Every muscle group the seven exercises can train — used to spot gaps in a week. */
export const ALL_MUSCLE_GROUPS = ["Quads", "Glutes", "Hamstrings", "Chest", "Shoulders", "Triceps", "Biceps"];

/**
 * MediaPipe landmark indices whose visibility gates rep counting, with the name
 * shown to the user when one is missing.
 *
 * Squat omits the knee on purpose: at the bottom of a forward lean the torso
 * partly occludes the knee so its confidence drops below the gate, but it is
 * still physically between the (visible) hip and ankle. MediaPipe keeps
 * estimating its position, so we trust that estimate and let analyzeSquat run
 * the form check instead of bailing with a spurious "knees not visible" warning.
 */
export const EXERCISE_REQUIRED_JOINTS: Record<string, Array<[number, string]>> = {
  Squat:         [[23, "hip"], [27, "ankle"]],
  Lunge:         [[23, "hip"], [25, "knee"], [27, "ankle"]],
  PushUp:        [[11, "shoulder"], [13, "elbow"], [15, "wrist"]],
  ShoulderPress: [[11, "shoulder"], [13, "elbow"], [15, "wrist"]],
  BicepCurl:     [[13, "elbow"], [15, "wrist"]],
  LateralRaise:  [[11, "shoulder"], [13, "elbow"], [15, "wrist"]],
  TricepDip:     [[11, "shoulder"], [13, "elbow"], [15, "wrist"]],
};

/**
 * Per-exercise UI label for the current phase. The analyzer's `phase` field uses
 * "up"/"down" with semantics that flip across exercises (a curl's "down" means
 * fully curled, not arms-down), so the live overlay shows body positions instead.
 */
export const PHASE_LABELS: Record<string, { up: string; down: string }> = {
  Squat:         { up: "Standing", down: "Bottom" },
  PushUp:        { up: "Top",      down: "Bottom" },
  ShoulderPress: { up: "Locked",   down: "Racked" },
  Lunge:         { up: "Standing", down: "Bottom" },
  BicepCurl:     { up: "Extended", down: "Curled" },
  LateralRaise:  { up: "At side",  down: "Raised" },
  TricepDip:     { up: "Top",      down: "Bottom" },
};

/** Camera setup instructions, shown while waiting for the lifter to get in position. */
export const EXERCISE_SETUP: Record<string, { emoji: string; tips: string[] }> = {
  Squat:         { emoji: "🦵", tips: ["Camera to your SIDE — full body visible", "Feet shoulder-width apart", "Head to ankles must be in frame"] },
  Lunge:         { emoji: "🦵", tips: ["Camera to your SIDE — full body visible", "Stand at one end of your space", "Head to ankles must be in frame"] },
  PushUp:        { emoji: "💪", tips: ["Camera to your SIDE on the floor", "Get into push-up position (facing sideways)", "Shoulder, elbow & wrist must be in frame"] },
  ShoulderPress: { emoji: "🏋️", tips: ["Face the camera", "Weights at shoulder level to start", "Full upper body in frame"] },
  BicepCurl:     { emoji: "💪", tips: ["Face the camera", "Arms extended at your sides", "Full arms visible from shoulder to wrist"] },
  LateralRaise:  { emoji: "🙌", tips: ["Face the camera", "Arms at your sides to start", "Full width — both elbows visible"] },
  TricepDip:     { emoji: "🪑", tips: ["Camera to your SIDE", "Sit at the edge of a sturdy chair or bench", "Hands on the edge, fingers pointing forward", "Shoulder, elbow & wrist must be in frame"] },
};

/**
 * Unilateral exercises train one side at a time, so one "set" is two rounds of
 * the target reps with a switch-sides prompt in between.
 */
const UNILATERAL_EXERCISES = new Set<string>(["Lunge"]);

export const isUnilateral = (exercise?: string): boolean => !!exercise && UNILATERAL_EXERCISES.has(exercise);
