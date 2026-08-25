import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { expandFrame, type PoseRecording } from "./poseRecording";
import { EXERCISE_ANALYZERS, createExerciseState, smoothLandmarks } from "./pose";

export type ReplayResult = {
  reps: number;
  faults: { frame: number; msg: string }[];
  repAngles: { min: number; max: number }[];
};

/**
 * Run an analyzer over a recorded landmark stream exactly as the live loop would.
 *
 * `opts.alpha` re-smooths the recorded frames. Recordings are captured POST-smoothing,
 * so this stacks on top of what was already applied — useful for asking "would more
 * damping have helped?", not for reconstructing the raw sensor signal.
 */
export function replayRecording(
  rec: PoseRecording,
  opts: { alpha?: number } = {},
): ReplayResult {
  const analyze = EXERCISE_ANALYZERS[rec.exercise];
  if (!analyze) {
    throw new Error(
      `Unknown exercise "${rec.exercise}" — expected one of ${Object.keys(EXERCISE_ANALYZERS).join(", ")}`,
    );
  }

  const state = createExerciseState();
  const faults: ReplayResult["faults"] = [];
  const repAngles: ReplayResult["repAngles"] = [];

  let prev: NormalizedLandmark[] | null = null;
  let lastReps = 0;
  let min = Infinity;
  let max = -Infinity;
  let lastFaultMsg = "";
  let lastPhase: "up" | "down" | null = null;

  rec.frames.forEach((frame, i) => {
    let pose = expandFrame(frame);
    if (opts.alpha !== undefined) {
      pose = smoothLandmarks(prev, pose, opts.alpha);
      prev = pose;
    }

    const analysis = analyze(pose, state);

    if (analysis.driverAngle > 0) {
      min = Math.min(min, analysis.driverAngle);
      max = Math.max(max, analysis.driverAngle);
    }

    // Latched faults persist across frames; only record each one once, on the
    // frame it first appears, so a 40-frame fault isn't 40 log lines.
    if (!analysis.isGoodForm && analysis.detectedError && analysis.detectedError !== lastFaultMsg) {
      faults.push({ frame: i, msg: analysis.detectedError });
    }
    lastFaultMsg = analysis.isGoodForm ? "" : analysis.detectedError;

    if (analysis.reps > lastReps) {
      repAngles.push({ min, max });
      lastReps = analysis.reps;
      min = Infinity;
      max = -Infinity;
    } else if (lastPhase === "down" && analysis.phase === "up") {
      // Phase went back to "up" without a rep being counted — a rejected or
      // partial rep. Its angle range must not bleed into the next counted rep.
      min = Infinity;
      max = -Infinity;
    }
    lastPhase = analysis.phase;
  });

  return { reps: state.reps, faults, repAngles };
}
