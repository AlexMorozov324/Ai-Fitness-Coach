import React, { useState, useEffect, useRef, useCallback } from "react";
import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { ExerciseLog, WorkoutSession, WorkoutProgram, DailyCheckin, SessionSaveResult } from "../types";
import { api } from "../lib/api";
import {
  EXERCISE_ANALYZERS,
  createExerciseState,
  getPoseRuntime,
  drawPose,
  MIN_LANDMARK_VISIBILITY,
  smoothLandmarks,
  SMOOTHING_ALPHA,
} from "../lib/pose";
import { trimFrame, type PoseRecording } from "../lib/poseRecording";

// Gate the firehose of [POSE DEBUG] logs to dev only. Production builds at 15 Hz
// were paying real CPU + heap pressure for these. Phase-transition logs stay
// (rare, useful for QA).
const DEBUG_POSE = import.meta.env.DEV;
const dlog = (...args: unknown[]) => { if (DEBUG_POSE) console.log(...args); };

type SessionState = "CHECKIN" | "LOADING" | "NO_PROGRAM" | "CAMERA_ERROR" | "ANNOUNCING" | "WARMUP" | "WAITING_READY" | "EXERCISE_INTRO" | "IN_SET" | "RPE_INPUT" | "RESTING" | "COOLDOWN" | "FINISHED" | "DEBRIEFING";

// Cooldown stretches keyed by exercise name
const COOLDOWN_FOR_EXERCISE: Record<string, string[]> = {
  Squat:         ["Standing quad stretch — 30s each leg", "Pigeon pose hip opener — 30s each side"],
  Lunge:         ["Hip flexor lunge stretch — 30s each side", "Standing quad stretch — 30s each leg"],
  PushUp:        ["Doorway chest stretch — 30s each side", "Tricep overhead stretch — 20s each arm"],
  ShoulderPress: ["Cross-body shoulder stretch — 20s each arm", "Neck side stretch — 15s each side"],
  BicepCurl:     ["Wall bicep stretch — 30s each arm"],
  LateralRaise:  ["Cross-body shoulder stretch — 20s each arm"],
  TricepDip:     ["Overhead tricep stretch — 20s each arm", "Cross-body shoulder stretch — 20s each arm"],
};

// Throttle detection to ~15fps — enough for rep counting, saves CPU
const DETECTION_INTERVAL_MS = 66;

// Auto-download a landmark fixture for every set (dev builds only). On while the
// 7 exercises are being calibrated; flip to false once thresholds are locked, or
// delete this and the capture block with it.
const AUTO_RECORD_SETS = true;

// How long the final rep stays on screen (and audible) before the rest screen
// replaces it. Long enough to read, short enough not to feel like a stall.
const FINAL_REP_HOLD_MS = 800;

// MediaPipe landmark indices for exercise-critical joints + their human names
const EXERCISE_REQUIRED_JOINTS: Record<string, Array<[number, string]>> = {
  // Squat omits the knee on purpose: at the bottom of a forward lean the torso
  // partly occludes the knee so its confidence drops below the gate, but it's still
  // physically between the (visible) hip and ankle. MediaPipe keeps estimating its
  // position, so we trust that estimate and let analyzeSquat run the form check
  // instead of bailing with a spurious "knees not visible" warning.
  Squat:         [[23, "hip"], [27, "ankle"]],
  Lunge:         [[23, "hip"], [25, "knee"], [27, "ankle"]],
  PushUp:        [[11, "shoulder"], [13, "elbow"], [15, "wrist"]],
  ShoulderPress: [[11, "shoulder"], [13, "elbow"], [15, "wrist"]],
  BicepCurl:     [[13, "elbow"], [15, "wrist"]],
  LateralRaise:  [[11, "shoulder"], [13, "elbow"], [15, "wrist"]],
  TricepDip:     [[11, "shoulder"], [13, "elbow"], [15, "wrist"]],
};
// Single visibility knob, imported from pose.ts. Applies BOTH to this upstream
// "step back if joint is hidden" gate AND to the analyzer's internal isVisible() check.
// One number, two enforcement points — keeps them in sync.
const JOINT_VISIBILITY_THRESHOLD = MIN_LANDMARK_VISIBILITY;

// Per-exercise UI label for the current phase. The analyzer's `phase` field
// uses "up"/"down" with semantics that flip across exercises (e.g. curl "down"
// means fully curled, not arms-down). Map to body-position labels for the
// live overlay so users debugging their reps don't get confused.
const PHASE_LABELS: Record<string, { up: string; down: string }> = {
  Squat:         { up: "Standing", down: "Bottom" },
  PushUp:        { up: "Top",      down: "Bottom" },
  ShoulderPress: { up: "Locked",   down: "Racked" },
  Lunge:         { up: "Standing", down: "Bottom" },
  BicepCurl:     { up: "Extended", down: "Curled" },
  LateralRaise:  { up: "At side",  down: "Raised" },
  TricepDip:     { up: "Top",      down: "Bottom" },
};

// Per-exercise camera setup instructions (shown on WAITING_READY screen)
const EXERCISE_SETUP: Record<string, { emoji: string; tips: string[] }> = {
  Squat:         { emoji: "🦵", tips: ["Camera to your SIDE — full body visible", "Feet shoulder-width apart", "Head to ankles must be in frame"] },
  Lunge:         { emoji: "🦵", tips: ["Camera to your SIDE — full body visible", "Stand at one end of your space", "Head to ankles must be in frame"] },
  PushUp:        { emoji: "💪", tips: ["Camera to your SIDE on the floor", "Get into push-up position (facing sideways)", "Shoulder, elbow & wrist must be in frame"] },
  ShoulderPress: { emoji: "🏋️", tips: ["Face the camera", "Weights at shoulder level to start", "Full upper body in frame"] },
  BicepCurl:     { emoji: "💪", tips: ["Face the camera", "Arms extended at your sides", "Full arms visible from shoulder to wrist"] },
  LateralRaise:  { emoji: "🙌", tips: ["Face the camera", "Arms at your sides to start", "Full width — both elbows visible"] },
  TricepDip:     { emoji: "🪑", tips: ["Camera to your SIDE", "Sit at the edge of a sturdy chair or bench", "Hands on the edge, fingers pointing forward", "Shoulder, elbow & wrist must be in frame"] },
};

// Unilateral exercises train one side at a time, so one "set" is two rounds of
// the target reps with a switch-sides prompt in between. Add an exercise here if
// it is single-sided.
const UNILATERAL_EXERCISES = new Set<string>(["Lunge"]);
const isUnilateral = (name?: string) => !!name && UNILATERAL_EXERCISES.has(name);

export const LiveSessionView = ({
  userId,
  onEndSession,
  onGoToDashboard,
}: {
  userId: string;
  onEndSession: (sessionData: WorkoutSession) => Promise<SessionSaveResult>;
  onGoToDashboard: () => void;
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const requestRef = useRef<number>(0);
  const REST_BETWEEN_EXERCISES_SECONDS = 10;
  const streamRef = useRef<MediaStream | null>(null); // held so we can stop tracks on unmount

  // --- Check-in state ---
  const [checkin, setCheckin] = useState<DailyCheckin>({ sleepQuality: 3, energyLevel: 3, soreness: 3 });
  const [checkinSubmitting, setCheckinSubmitting] = useState(false);

  // --- Debrief state ---
  const [debriefResult, setDebriefResult] = useState<SessionSaveResult | null>(null);
  const [saveError, setSaveError] = useState(false);

  // --- Camera error state (denied / missing / stream lost / model failed) ---
  const [cameraErrorMsg, setCameraErrorMsg] = useState("");

  // --- UI State (drives re-renders) ---
  const [sessionState, setSessionState] = useState<SessionState>("CHECKIN");
  const [program, setProgram] = useState<WorkoutProgram | null>(null);
  const [currentExIndex, setCurrentExIndex] = useState(0);
  const [currentSet, setCurrentSet] = useState(1);
  const [currentReps, setCurrentReps] = useState(0);
  const [currentLeg, setCurrentLeg] = useState<1 | 2>(1); // unilateral exercises only
  const [restTimeLeft, setRestTimeLeft] = useState(0);
  const [feedback, setFeedback] = useState("Starting AI Engine...");
  const [detectedError, setDetectedError] = useState("");
  const [sessionLogs, setSessionLogs] = useState<ExerciseLog[]>([]);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [bodyDetected, setBodyDetected] = useState(true); // false = show "body not in frame" warning
  const [jointsWarning, setJointsWarning] = useState(""); // specific joint visibility warning

  // --- Live diagnostic overlay state (live angle + phase label) ---
  // Updated from the rAF loop, throttled to ~10 Hz to avoid re-render storms.
  const [liveAngle, setLiveAngle] = useState<number | null>(null);
  const [livePhaseLabel, setLivePhaseLabel] = useState<string>("");

  // --- Refs (read inside rAF loop — no stale closures) ---
  const sessionStateRef = useRef<SessionState>("CHECKIN");
  const programRef = useRef<WorkoutProgram | null>(null);
  const currentExIndexRef = useRef(0);
  const currentSetRef = useRef(1);
  const currentRepsRef = useRef(0);
  const currentLegRef = useRef<1 | 2>(1);  // which side of a unilateral set we're on
  const firstLegRepsRef = useRef(0);       // leg 1's reps, held while the counter resets for leg 2
  // Latched between the target-hitting rep and the deferred handleSetComplete, so
  // extra reps in that window can't double-log the set.
  const setCompletePendingRef = useRef(false);
  const lastFeedbackRef = useRef("");
  const sessionLogsRef = useRef<ExerciseLog[]>([]);
  const currentSetErrorsRef = useRef<string[]>([]);
  const exerciseStateRef = useRef(createExerciseState());
  const sessionStartRef = useRef<number>(0);
  const setStartRef = useRef<number>(0);
  const isSavingRef = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const lastDetectionRef = useRef(0); // timestamp of last detection — for fps throttle
  const repTimestampsRef = useRef<number[]>([]); // wall-clock ms of each rep in current set
  const detectedErrorRef = useRef(""); // mirror of detectedError state for rAF loop
  const pendingAfterRPERef = useRef<(() => void) | null>(null); // callback to run after RPE selected
  const lastOverlayUpdateRef = useRef(0); // last wall-clock ms we set live angle/phase state
  const lastPhaseRef = useRef<"up" | "down">("up"); // for phase-transition logging
  const pendingSpeakRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speakFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountedRef = useRef(false); // blocks deferred speech callbacks from firing state transitions after unmount
  const detectFailuresRef = useRef(0); // consecutive detectFrame crashes — bail to CAMERA_ERROR when excessive
  const smoothedRef = useRef<NormalizedLandmark[] | null>(null); // previous smoothed frame for the EMA
  const recordingRef = useRef<PoseRecording | null>(null);       // non-null while capturing
  const recLabelRef = useRef("");                                // filename suffix for the current capture

  // Cooldown
  const [cooldownItems, setCooldownItems] = useState<string[]>([]);
  const [cooldownStep, setCooldownStep] = useState(0);

  // Sync state + ref atomically
  const setSessionStateSync = (s: SessionState) => {
    sessionStateRef.current = s;
    setSessionState(s);
  };

  // RPE selection handler
  const handleRPESelect = useCallback((rpe: number) => {
    // Tag the most recent log entry
    const logs = sessionLogsRef.current;
    if (logs.length > 0) {
      logs[logs.length - 1] = { ...logs[logs.length - 1], rpe };
      setSessionLogs([...logs]);
    }
    pendingAfterRPERef.current?.();
    pendingAfterRPERef.current = null;
  }, []);

  // --- Speech helper ---
  const speak = useCallback((text: string, onEnd?: () => void) => {
    speechSynthesis.cancel();
    // Cancel any pending deferred speak — only the latest call should play.
    if (pendingSpeakRef.current !== null) {
      clearTimeout(pendingSpeakRef.current);
      pendingSpeakRef.current = null;
    }
    if (speakFallbackTimerRef.current !== null) {
      clearTimeout(speakFallbackTimerRef.current);
      speakFallbackTimerRef.current = null;
    }
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = 1.0;
    utter.pitch = 1.0;
    if (onEnd) {
      let called = false;
      // Guard against firing after unmount or once saving has started — a late
      // onEnd could otherwise restart the state machine (and the rAF loop) on a
      // dead component.
      const safeOnEnd = () => {
        if (called || unmountedRef.current || isSavingRef.current) return;
        called = true;
        onEnd();
      };
      utter.onend = safeOnEnd;
      // Chrome bug: onend sometimes never fires. 120ms/char ≈ 1.5× actual speech
      // time so this fires well after the utterance ends, never mid-speech.
      speakFallbackTimerRef.current = setTimeout(safeOnEnd, Math.max(3000, text.length * 120));
    }
    // Chrome bug: speak() called too soon after cancel() or onend is silently
    // dropped — this affects both the post-onend case and cancelling active speech.
    // 200ms gives Chrome enough time to fully reset in both scenarios.
    // pendingSpeakRef ensures a faster follow-up speak() cancels this timer first.
    pendingSpeakRef.current = setTimeout(() => {
      pendingSpeakRef.current = null;
      speechSynthesis.speak(utter);
    }, 200);
    setFeedback(text);
    lastFeedbackRef.current = text;
  }, []);

  // --- Dev-only pose capture (threshold calibration) -------------------------
  // Records the raw landmark stream of a set to a JSON fixture, replayed offline by
  // frontend/scripts/replay.ts. Two ways in: automatically around every set (below),
  // or by hand from the console via __poseRec.start("Squat") / .stop().
  // Never ships — the whole block is behind import.meta.env.DEV.

  const startRec = useCallback((exercise: string, label: string) => {
    recordingRef.current = { exercise, recordedAt: new Date().toISOString(), frames: [] };
    recLabelRef.current = label;
    console.log(`[poseRec] ▶ recording ${exercise}${label ? ` ${label}` : ""}`);
  }, []);

  const stopRec = useCallback(() => {
    const rec = recordingRef.current;
    recordingRef.current = null;
    if (!rec || rec.frames.length === 0) {
      console.warn("[poseRec] nothing recorded");
      return;
    }
    // Filename carries the set label so 8 downloads don't become an unsortable pile.
    // The `exercise` FIELD stays the exact analyzer name — replay.ts validates it.
    const label = recLabelRef.current ? `-${recLabelRef.current}` : "";
    const name = `${rec.exercise.toLowerCase()}${label}.json`;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(rec)], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
    console.log(`[poseRec] ■ wrote ${name} — ${rec.frames.length} frames`);
  }, []);

  // Auto-record: capture starts when a set starts and downloads when it ends. The
  // cleanup fires on any transition out of IN_SET (rest, next exercise, finish,
  // unmount), so there is no path where a set is recorded but never written.
  useEffect(() => {
    if (!import.meta.env.DEV || !AUTO_RECORD_SETS) return;
    if (sessionState !== "IN_SET") return;
    const exercise = programRef.current?.exercises[currentExIndexRef.current]?.name;
    if (!exercise) return;
    startRec(
      exercise,
      `set${currentSetRef.current}${isUnilateral(exercise) ? `_leg${currentLegRef.current}` : ""}`,
    );
    return () => stopRec();
  }, [sessionState, startRec, stopRec]);

  // Manual console escape hatch — for re-recording one bad take without
  // restarting the whole session.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const hook = {
      start: (exercise = "Unknown", label = "manual") => startRec(exercise, label),
      stop: stopRec,
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- dev-only console hook
    (window as any).__poseRec = hook;
    return () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- dev-only console hook
      delete (window as any).__poseRec;
    };
  }, [startRec, stopRec]);

  // --- Session elapsed timer ---
  useEffect(() => {
    const isActive =
      sessionState === "WAITING_READY" ||
      sessionState === "IN_SET" ||
      sessionState === "RESTING";
    if (!isActive || sessionStartRef.current === 0) return;
    const id = setInterval(
      () => setElapsedSeconds(Math.floor((Date.now() - sessionStartRef.current) / 1000)),
      1000
    );
      dlog("[POSE DEBUG] SESSION STATE:", sessionState);
    return () => clearInterval(id);
  }, [sessionState]);

  // --- Set completion handler (reads refs — safe to call from rAF loop) ---
  const handleSetComplete = useCallback(() => {
    const prog = programRef.current;
    const exercise = prog?.exercises[currentExIndexRef.current];
    if (!prog || !exercise) return;

    const durationSeconds = Math.max(1, Math.round((Date.now() - setStartRef.current) / 1000));
    // A unilateral set is both legs: log them as one entry so the set count stays
    // right, with reps and target both doubled so completion ratios still hold.
    const legs = isUnilateral(exercise.name) ? 2 : 1;
    const log: ExerciseLog = {
      name: exercise.name,
      reps: firstLegRepsRef.current + currentRepsRef.current,
      durationSeconds,
      feedback: [...currentSetErrorsRef.current],
      setNumber: currentSetRef.current,
      targetReps: exercise.reps * legs,
    };
    sessionLogsRef.current = [...sessionLogsRef.current, log];
    setSessionLogs([...sessionLogsRef.current]);
    currentSetErrorsRef.current = [];
    firstLegRepsRef.current = 0;
    currentLegRef.current = 1;
    setCurrentLeg(1);

    const isLastSet = currentExIndexRef.current + 1 >= prog.exercises.length
      && currentSetRef.current >= exercise.sets;

    const goToResting = () => {
      const isLastSetOfExercise = currentSetRef.current >= exercise.sets;
      if (!isLastSetOfExercise) {
        currentSetRef.current += 1;
        setCurrentSet(currentSetRef.current);
        setRestTimeLeft(exercise.restSeconds);
        speak(`Rest for ${exercise.restSeconds} seconds.`);
        setSessionStateSync("RESTING");
      } else {
        currentExIndexRef.current += 1;
        setCurrentExIndex(currentExIndexRef.current);
        currentSetRef.current = 1;
        setCurrentSet(1);
        const nextEx = prog.exercises[currentExIndexRef.current];
        setRestTimeLeft(REST_BETWEEN_EXERCISES_SECONDS);
        speak(`Next: ${nextEx.name}.`);
        setSessionStateSync("RESTING");
      }
    };

    const goToCooldown = () => {
      setSessionStateSync("FINISHED");
      speak("Last set done! Great work!");
    };

    // RPE_INPUT temporarily bypassed — skip straight to rest/cooldown.
    speak(`Set ${isLastSet ? "complete" : currentSetRef.current + " done"}!`);
    if (isLastSet) { goToCooldown(); } else { goToResting(); }
  }, [speak]);

  // --- Half-time of a unilateral set: prompt the switch and run the same reps again ---
  // Re-enters EXERCISE_INTRO, which already speaks, resets the analyzer and the rep
  // counter, then drops back into IN_SET. We never check which leg is actually used.
  const startSecondLeg = useCallback(() => {
    firstLegRepsRef.current = currentRepsRef.current;
    currentLegRef.current = 2;
    setCurrentLeg(2);
    setSessionStateSync("EXERCISE_INTRO");
  }, []);

  // --- Save & exit ---
 const saveAndExit = useCallback(async () => {
  if (isSavingRef.current) return;
  isSavingRef.current = true;
  // Immediately kill all timers, countdowns, and the rAF loop before any async work.
  // Without this, the rest countdown keeps ticking while the API call is in flight.
  setIsSaving(true);
  setSessionStateSync("FINISHED");

  cancelAnimationFrame(requestRef.current);
  speechSynthesis.cancel();

  streamRef.current?.getTracks().forEach((t) => t.stop());
  streamRef.current = null;

  if (videoRef.current) {
    videoRef.current.pause();
    videoRef.current.srcObject = null;
  }

  // Nothing was logged (e.g. exited before the first set finished) — don't
  // pollute history/streaks with an empty session, just go back.
  if (sessionLogsRef.current.length === 0) {
    onGoToDashboard();
    return;
  }

  const totalDurationSeconds =
    sessionStartRef.current > 0
      ? Math.round((Date.now() - sessionStartRef.current) / 1000)
      : 0;

  try {
    const result = await onEndSession({
      id: crypto.randomUUID(),
      userId,
      date: new Date().toISOString(),
      totalDurationSeconds,
      exercises: sessionLogsRef.current,
      programName: programRef.current?.workoutName,
    });
    setDebriefResult(result);
  } catch {
    // Backend unreachable — still show the local summary so the workout isn't
    // "lost" on screen, and be explicit that it wasn't saved.
    setSaveError(true);
    setDebriefResult({
      id: "",
      adjustments: [],
      debrief:
        "Your workout couldn't be saved to the server (connection problem). " +
        "The summary above is from this device only — check that the backend is running and try again from the Dashboard.",
    });
  }
  setSessionStateSync("DEBRIEFING");
}, [userId, onEndSession, onGoToDashboard]);

  // --- 1. Init: camera + MediaPipe (fires once when LOADING state is entered after check-in) ---
  useEffect(() => {
    if (sessionState !== "LOADING") return;
    let stale = false; // true if this effect run was cleaned up before init finished

    const init = async () => {
      try {
        const p = await api.getProfile();
        if (p?.currentProgram?.exercises?.length) {
          programRef.current = p.currentProgram;
          setProgram(p.currentProgram);
        } else {
          // No program → nothing the camera can track. Be honest about it
          // instead of opening a "free practice" session that counts nothing.
          if (!stale) setSessionStateSync("NO_PROGRAM");
          return;
        }
      } catch {
        if (!stale) {
          setCameraErrorMsg("Could not reach the server to load your program. Check that the backend is running.");
          setSessionStateSync("CAMERA_ERROR");
        }
        return;
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        if (!stale) {
          setCameraErrorMsg("This browser doesn't support camera access. Use Chrome or Edge over http://localhost.");
          setSessionStateSync("CAMERA_ERROR");
        }
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        if (stale) { stream.getTracks().forEach(t => t.stop()); return; }
        streamRef.current = stream;
        // If the camera dies mid-session (revoked permission, unplugged,
        // grabbed by another app) surface it instead of silently freezing.
        stream.getVideoTracks().forEach((track) => {
          track.onended = () => {
            if (unmountedRef.current || isSavingRef.current) return;
            cancelAnimationFrame(requestRef.current);
            speechSynthesis.cancel();
            setCameraErrorMsg("The camera stream stopped. It may be in use by another app or its permission was revoked.");
            setSessionStateSync("CAMERA_ERROR");
          };
        });
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => { /* autoplay block is unlikely with muted+playsInline */ });
        }
        await getPoseRuntime();
        if (!stale) setSessionStateSync("ANNOUNCING");
      } catch (err) {
        if (!stale) {
          const isPermission = err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError");
          const isMissing = err instanceof DOMException && (err.name === "NotFoundError" || err.name === "OverconstrainedError");
          setCameraErrorMsg(
            isPermission
              ? "Camera access was denied. Allow camera access for this site in your browser, then try again."
              : isMissing
                ? "No camera was found on this device. Connect a webcam and try again."
                : "The camera or the pose-detection model couldn't be started. Check your camera and internet connection, then try again.",
          );
          setSessionStateSync("CAMERA_ERROR");
        }
      }
    };

    init();
    return () => { stale = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionState]);

  // Cleanup camera + animation on unmount only
  useEffect(() => {
    return () => {
      unmountedRef.current = true;
      cancelAnimationFrame(requestRef.current);
      speechSynthesis.cancel();
      if (pendingSpeakRef.current !== null) clearTimeout(pendingSpeakRef.current);
      if (speakFallbackTimerRef.current !== null) clearTimeout(speakFallbackTimerRef.current);
      streamRef.current?.getTracks().forEach(t => t.stop());
    };
  }, []);

  // --- 2. Announce program → warmup or start ---
  useEffect(() => {
    if (sessionState !== "ANNOUNCING") return;
    const prog = programRef.current;
    const hasWarmup = (prog?.warmup?.length ?? 0) > 0;
    const intro = prog?.exercises.length
      ? `Welcome to ${prog.workoutName}. Today: ${prog.exercises.length} exercise${prog.exercises.length > 1 ? "s" : ""}. ${hasWarmup ? "Let's start with your warmup." : `Starting with ${prog.exercises[0].name}, ${prog.exercises[0].sets} sets of ${prog.exercises[0].reps}. Raise both hands when you're ready!`}`
      : "No program loaded. Raise your hands to start free practice.";

    speak(intro, () => {
      if (hasWarmup) {
        setSessionStateSync("WARMUP");
      } else {
        sessionStartRef.current = Date.now();
        setSessionStateSync("WAITING_READY");
        startDetectionLoop();
      }
    });
      dlog("[POSE DEBUG] SESSION STATE:", sessionState);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionState]);

  // --- 2b. Voice-guided warmup ---
  const [warmupStep, setWarmupStep] = useState(0);
  useEffect(() => {
    if (sessionState !== "WARMUP") return;
    const warmup = programRef.current?.warmup ?? [];
    if (warmupStep >= warmup.length) {
      speak("Warmup complete! Get into position and raise both hands when ready.");
      sessionStartRef.current = Date.now();
      setSessionStateSync("WAITING_READY");
      startDetectionLoop();
      return;
    }
    const item = warmup[warmupStep];
    speak(`Step ${warmupStep + 1}: ${item}. Take about 30 seconds.`);
    dlog("[POSE DEBUG] SESSION STATE:", sessionState);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionState, warmupStep]);

  // --- 2c. Exercise intro — announce exercise details before starting the set ---
useEffect(() => {
  if (sessionState !== "EXERCISE_INTRO") return;

  const prog = programRef.current;
  const ex = prog?.exercises[currentExIndexRef.current];

  const switchingLegs = currentLegRef.current === 2;

  let announcement: string;
  if (switchingLegs) {
    announcement = `Switch legs! Now the other side. ${ex?.reps ?? ""} reps. Go!`;
  } else if (ex) {
    const setWord = currentSetRef.current === 1 ? "First set" : `Set ${currentSetRef.current}`;
    const totalSets = ex.sets;
    const isFirstExercise = currentExIndexRef.current === 0 && currentSetRef.current === 1;

    if (isFirstExercise) {
      announcement = `First exercise: ${ex.name}. ${totalSets} sets of ${ex.reps} reps, with ${ex.restSeconds} seconds rest between sets. ${ex.coachNotes ? ex.coachNotes + ". " : ""}${setWord}, ${ex.reps} reps. Go!`;
    } else {
      announcement = `${setWord} of ${ex.name}. ${ex.reps} reps. Go!`;
    }
  } else {
    announcement = "Go!";
  }

  speak(announcement);

  const timeout = window.setTimeout(() => {
    // Leg 2 continues the same set — keep the original start time so the logged
    // duration covers both legs.
    if (!switchingLegs) setStartRef.current = Date.now();
    exerciseStateRef.current = createExerciseState();
    lastPhaseRef.current = "up"; // matches createExerciseState's initial phase
    repTimestampsRef.current = [];
    currentRepsRef.current = 0;
    setCurrentReps(0);
    setCompletePendingRef.current = false;
    setDetectedError("");
    setSessionStateSync("IN_SET");
  }, switchingLegs ? 5000 : 2500);

  return () => window.clearTimeout(timeout);
// eslint-disable-next-line react-hooks/exhaustive-deps
}, [sessionState, currentSet, currentExIndex]);


  // --- 3. Rest countdown ---
  useEffect(() => {
    if (sessionState !== "RESTING" || restTimeLeft <= 0) return;
    const id = setTimeout(() => setRestTimeLeft(r => r - 1), 1000);
    return () => clearTimeout(id);
  }, [sessionState, restTimeLeft]);

  useEffect(() => {
    if (sessionState !== "RESTING" || restTimeLeft > 0) return;
    speak(
      `Go! Raise your hands to begin.`,
      () => setSessionStateSync("WAITING_READY")
    );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restTimeLeft, sessionState]);

  // --- 4. Core detection loop (all reads via refs — zero stale closures) ---
const startDetectionLoop = () => {
  const detectFrame = async () => {
    try {
      const state = sessionStateRef.current;
      dlog("[POSE DEBUG] FRAME STATE:", state, "time:", performance.now());

      // States where the loop should stop entirely (terminal / error states).
      if (state === "CAMERA_ERROR" || state === "NO_PROGRAM" || state === "FINISHED" || state === "DEBRIEFING") {
        return;
      }

      // states where we do not need live pose detection
      if (
        state === "LOADING" ||
        state === "ANNOUNCING" ||
        state === "WARMUP" ||
        state === "RESTING" ||
        state === "RPE_INPUT" ||
        state === "COOLDOWN"
      ) {
        dlog("[POSE DEBUG] skipping detection in state:", state);
        requestRef.current = requestAnimationFrame(detectFrame);
        return;
      }

      const video = videoRef.current;
      if (
        !video ||
        video.readyState < 2 ||
        video.videoWidth === 0 ||
        video.videoHeight === 0
      ) {
        dlog(
          "[POSE DEBUG] video not ready:",
          !!video,
          video?.readyState,
          video?.videoWidth,
          video?.videoHeight
        );
        requestRef.current = requestAnimationFrame(detectFrame);
        return;
      }

      const now = performance.now();
      if (now - lastDetectionRef.current < DETECTION_INTERVAL_MS) {
        requestRef.current = requestAnimationFrame(detectFrame);
        return;
      }
      lastDetectionRef.current = now;

      dlog(
        "[POSE DEBUG] before detectForVideo",
        "state:",
        state,
        "video:",
        video.videoWidth,
        video.videoHeight
      );

      const { landmarker } = await getPoseRuntime();
      const results = landmarker.detectForVideo(video, now);

      dlog("[POSE DEBUG] landmarks count:", results.landmarks?.length ?? 0);

      if (results.landmarks?.length) {
        setBodyDetected(true);
        // Smooth BEFORE anything reads the landmarks — drawing, gates and analyzers
        // must all see the same frame the replay harness will see.
        const pose = smoothLandmarks(smoothedRef.current, results.landmarks[0], SMOOTHING_ALPHA);
        smoothedRef.current = pose;

        if (recordingRef.current) {
          recordingRef.current.frames.push(trimFrame(now, pose));
        }

        dlog("[POSE DEBUG] nose:", pose[0]?.x, pose[0]?.y);

        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");

        if (canvas && ctx) {
          if (
            canvas.width !== video.videoWidth ||
            canvas.height !== video.videoHeight
          ) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            dlog("[POSE DEBUG] canvas resized:", canvas.width, canvas.height);
          }

          drawPose(ctx, pose, !!detectedErrorRef.current, canvas.width, canvas.height);
          dlog("[POSE DEBUG] drawPose done");
        }

        const [lw, rw, ls, rs] = [pose[15], pose[16], pose[11], pose[12]];
        const handsUp = lw.y < ls.y && rw.y < rs.y;

        dlog("[POSE DEBUG] handsUp:", handsUp, "state:", state);

        if (state === "WAITING_READY" && handsUp) {
          dlog("[POSE DEBUG] transition WAITING_READY -> EXERCISE_INTRO");
          setSessionStateSync("EXERCISE_INTRO");
          requestRef.current = requestAnimationFrame(detectFrame);
          return;
        }

        if (state === "IN_SET") {
          const prog = programRef.current;
          const exName = prog?.exercises[currentExIndexRef.current]?.name;
          const analyzeFn = exName ? EXERCISE_ANALYZERS[exName] : undefined;

          dlog("[POSE DEBUG] in set, exercise:", exName);

          if (exName && analyzeFn) {
            const required = EXERCISE_REQUIRED_JOINTS[exName] ?? [];
            const hiddenJoints = required
              .filter(([idx]) => (pose[idx]?.visibility ?? 0) < JOINT_VISIBILITY_THRESHOLD)
              .map(([, name]) => name);

            if (hiddenJoints.length > 0) {
              dlog("[POSE DEBUG] hidden joints:", hiddenJoints);
              setJointsWarning(
                `${hiddenJoints.join(" & ")} not visible — step back so your full body is in frame`
              );
              setLiveAngle(null);
              setLivePhaseLabel("");
              requestRef.current = requestAnimationFrame(detectFrame);
              return;
            } else {
              setJointsWarning("");
            }
          }

          if (analyzeFn) {
            const analysis = analyzeFn(pose, exerciseStateRef.current);
            const target = prog?.exercises[currentExIndexRef.current]?.reps ?? 10;

            dlog("[POSE DEBUG] analysis:", {
              reps: analysis.reps,
              phase: analysis.phase,
              feedback: analysis.feedback,
              detectedError: analysis.detectedError,
              target,
            });

            // Always-on phase-transition log — rare, useful for tuning thresholds
            // ("down → up @ angle=152° rep=3"). One line per rep, not per frame.
            if (analysis.phase !== lastPhaseRef.current) {
              console.log(
                `[POSE] ${exName}: ${lastPhaseRef.current} → ${analysis.phase} @ angle=${analysis.driverAngle.toFixed(1)}° rep=${analysis.reps}`
              );
              lastPhaseRef.current = analysis.phase;
            }

            // Throttle live overlay updates to ~10 Hz so React doesn't re-render
            // every 66 ms detection tick. Skip when driverAngle is 0 (visibility-fail
            // return path from the analyzer — no real measurement).
            if (now - lastOverlayUpdateRef.current >= 100 && analysis.driverAngle > 0) {
              lastOverlayUpdateRef.current = now;
              setLiveAngle(analysis.driverAngle);
              const labels = exName ? PHASE_LABELS[exName] : undefined;
              setLivePhaseLabel(labels ? labels[analysis.phase] : analysis.phase);
            }

            if (analysis.reps > currentRepsRef.current && !setCompletePendingRef.current) {
              currentRepsRef.current = analysis.reps;
              setCurrentReps(analysis.reps);
              repTimestampsRef.current.push(Date.now());

              if (analysis.reps >= target) {
                dlog("[POSE DEBUG] set complete");
                // Defer the state change by one beat so React actually paints the
                // final rep and the user hears it. Calling handleSetComplete() in
                // the same synchronous block batches the transition into the same
                // commit, so the counter jumps from target-1 straight to the rest
                // screen and the last rep looks like it was never counted.
                setCompletePendingRef.current = true;
                speak(String(analysis.reps));
                // Half a unilateral set: switch sides instead of ending the set.
                const switchingLegs = isUnilateral(exName) && currentLegRef.current === 1;
                window.setTimeout(() => {
                  if (unmountedRef.current || isSavingRef.current) return;
                  if (switchingLegs) startSecondLeg(); else handleSetComplete();
                }, FINAL_REP_HOLD_MS);
              } else {
                const remaining = target - analysis.reps;
                let cue: string;

                if (remaining <= 3 && remaining > 0) {
                  cue = remaining === 1 ? "Last one — make it count!" : `${remaining} more!`;
                } else if (analysis.reps === Math.floor(target / 2)) {
                  cue = "Halfway! Keep it up!";
                } else {
                  cue = String(analysis.reps);

                  const ts = repTimestampsRef.current;
                  if (ts.length >= 3) {
                    const baselineMs = ts[1] - ts[0];
                    const recentMs = ts[ts.length - 1] - ts[ts.length - 2];
                    if (baselineMs > 500 && recentMs > baselineMs * 1.6) {
                      cue += " — push through!";
                    }
                  }
                }

                // A rep that counts can still carry coaching ("Go deeper — elbows to
                // 90°!"). The analyzer emits it on the very frame the rep lands, and
                // this branch owns that frame — spoken separately it would just be
                // cancelled by the count, so it rides along in the same utterance.
                if (analysis.feedback) cue += ` ${analysis.feedback}`;

                dlog("[POSE DEBUG] speak cue:", cue);
                speak(cue);
              }
            } else if (analysis.feedback && analysis.feedback !== lastFeedbackRef.current) {
              dlog("[POSE DEBUG] speak feedback:", analysis.feedback);
              speak(analysis.feedback);
            }

            const err = analysis.detectedError;
            detectedErrorRef.current = err;

            if (err) {
              setDetectedError(err);
              if (!currentSetErrorsRef.current.includes(err)) {
                currentSetErrorsRef.current.push(err);
              }
            } else {
              setDetectedError("");
            }
          }
        }
      } else {
        smoothedRef.current = null; // don't blend across a tracking gap
        dlog("[POSE DEBUG] no landmarks");

        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        if (canvas && ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
        }

        if (
          state === "IN_SET" ||
          state === "WAITING_READY" ||
          state === "EXERCISE_INTRO"
        ) {
          setBodyDetected(false);
        }

        setLiveAngle(null);
        setLivePhaseLabel("");

        setJointsWarning("");
        detectedErrorRef.current = "";
        setDetectedError("");
      }
      detectFailuresRef.current = 0;
    } catch (err) {
      console.error("[POSE] detectFrame failed:", err);
      // ~45 consecutive failures ≈ 3 seconds of nothing but errors (model gone,
      // GPU context lost...) — stop looping and show a recoverable error screen.
      detectFailuresRef.current += 1;
      if (detectFailuresRef.current > 45) {
        detectFailuresRef.current = 0;
        cancelAnimationFrame(requestRef.current);
        speechSynthesis.cancel();
        setCameraErrorMsg("Pose detection stopped working. Check your camera and internet connection, then try again.");
        setSessionStateSync("CAMERA_ERROR");
        return;
      }
    }

    requestRef.current = requestAnimationFrame(detectFrame);
  };

  detectFrame();
};  // --- Check-in submit ---
  const handleCheckinSubmit = async () => {
    setCheckinSubmitting(true);
    try {
      await api.saveCheckin(checkin);
    } catch { /* non-blocking */ } finally {
      setCheckinSubmitting(false);
      setSessionStateSync("LOADING");
    }
  };

  // --- Helpers ---
  const formatDuration = (s: number) => `${Math.floor(s / 60)}m ${s % 60}s`;
  const currentExercise = program?.exercises[currentExIndex];
  const totalReps = sessionLogs.reduce((sum, l) => sum + l.reps, 0);

  // --- CHECKIN screen (full-page, before camera) ---
  if (sessionState === "CHECKIN") {
    const SliderRow = ({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) => (
      <div className="space-y-2">
        <div className="flex justify-between items-center">
          <span className="text-slate-300 font-medium">{label}</span>
          <span className="text-blue-400 font-bold text-lg w-6 text-center">{value}</span>
        </div>
        <input
          type="range" min={1} max={5} step={1} value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="w-full accent-blue-500 cursor-pointer"
        />
        <div className="flex justify-between text-xs text-slate-500">
          <span>Poor</span><span>Excellent</span>
        </div>
      </div>
    );

    return (
      <div className="min-h-screen bg-slate-900 text-white flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-md space-y-6">
          <div className="text-center">
            <span className="text-5xl">🌅</span>
            <h1 className="text-3xl font-bold mt-3 mb-1">Pre-Session Check-In</h1>
            <p className="text-slate-400">How are you feeling today?</p>
          </div>

          <div className="bg-slate-800 rounded-2xl p-6 border border-slate-700 space-y-6">
            <SliderRow
              label="😴 Sleep Quality"
              value={checkin.sleepQuality}
              onChange={(v) => setCheckin((c) => ({ ...c, sleepQuality: v }))}
            />
            <SliderRow
              label="⚡ Energy Level"
              value={checkin.energyLevel}
              onChange={(v) => setCheckin((c) => ({ ...c, energyLevel: v }))}
            />
            <SliderRow
              label="💪 Muscle Soreness"
              value={checkin.soreness}
              onChange={(v) => setCheckin((c) => ({ ...c, soreness: v }))}
            />
            <div className="space-y-2">
              <label className="text-slate-300 font-medium">Notes (optional)</label>
              <input
                type="text"
                value={checkin.notes ?? ""}
                onChange={(e) => setCheckin((c) => ({ ...c, notes: e.target.value || undefined }))}
                placeholder="e.g. left shoulder feels tight"
                className="w-full bg-slate-900 border border-slate-600 rounded-xl px-4 py-3 text-white placeholder-slate-500 outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          <button
            onClick={handleCheckinSubmit}
            disabled={checkinSubmitting}
            className="w-full bg-blue-600 hover:bg-blue-500 text-white font-bold py-4 rounded-xl text-lg transition-all shadow-lg disabled:opacity-50"
          >
            {checkinSubmitting ? "Saving..." : "Let's Train! →"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-screen w-full bg-slate-900 overflow-hidden flex flex-col">

      {/* ── Header ── */}
      <div className="absolute top-0 w-full z-10 p-4 md:p-6 bg-gradient-to-b from-black/80 to-transparent flex justify-between items-start">
        <div>
          <h2 className="text-2xl font-bold text-white mb-1">
            {currentExercise?.name ?? "Free Practice"}
          </h2>
          {program && sessionState !== "LOADING" && sessionState !== "ANNOUNCING" && (
            <div className="flex gap-2 flex-wrap text-xs font-bold mt-1">
              <span className="bg-blue-600/80 text-white px-2.5 py-1 rounded-full">
                Set {currentSet} / {currentExercise?.sets ?? "—"}
              </span>
              <span className="bg-green-600/80 text-white px-2.5 py-1 rounded-full">
                Target {currentExercise?.reps ?? "—"} reps
              </span>
              {elapsedSeconds > 0 && (
                <span className="bg-slate-700/80 text-slate-300 px-2.5 py-1 rounded-full font-mono">
                  ⏱ {formatDuration(elapsedSeconds)}
                </span>
              )}
            </div>
          )}
        </div>
        {sessionState !== "FINISHED" && sessionState !== "DEBRIEFING" &&
          sessionState !== "CAMERA_ERROR" && sessionState !== "NO_PROGRAM" && (
          <button
            onClick={saveAndExit}
            className="bg-red-500/80 hover:bg-red-500 text-white px-4 py-2 rounded-xl font-bold backdrop-blur-md transition-all text-sm"
          >
            End Early
          </button>
        )}
      </div>

      {/* ── Camera Feed ── */}
      <div className="flex-1 relative flex items-center justify-center bg-black">
        <video
          ref={videoRef}
            className="absolute inset-0 w-full h-full object-contain scale-x-[-1]"
          playsInline
          muted
        />
        <canvas
          ref={canvasRef}
          className="absolute inset-0 w-full h-full object-contain scale-x-[-1]"
        />

        {/* Live diagnostic overlay — shows the joint angle driving rep counting +
            current phase label. Sibling of the mirrored video/canvas so it renders
            unmirrored. Visible only during IN_SET. */}
        {sessionState === "IN_SET" && liveAngle != null && (
          <div className="absolute top-3 right-3 bg-slate-900/80 backdrop-blur-sm border border-slate-700 rounded-lg px-3 py-2 text-right pointer-events-none">
            <div className="text-2xl font-mono font-bold text-blue-300 tabular-nums leading-tight">
              {liveAngle.toFixed(0)}°
            </div>
            {livePhaseLabel && (
              <div className="text-xs uppercase tracking-wider text-slate-400 mt-0.5">
                {livePhaseLabel}
              </div>
            )}
          </div>
        )}

        {/* NO_PROGRAM — honest empty state instead of a session that can't track anything */}
        {sessionState === "NO_PROGRAM" && (
          <div className="absolute inset-0 bg-slate-900/97 flex flex-col items-center justify-center text-center p-8">
            <span className="text-5xl mb-4">📋</span>
            <h2 className="text-3xl font-bold text-white mb-2">No Active Program</h2>
            <p className="text-slate-400 max-w-sm mb-8">
              You need a workout program before starting a camera session, so the AI knows
              which exercises to track. Generate one from your Profile, ask the AI Coach, or build one manually.
            </p>
            <button
              onClick={onGoToDashboard}
              className="bg-blue-600 hover:bg-blue-500 text-white font-bold px-8 py-3 rounded-xl text-lg transition-all"
            >
              Back to Dashboard
            </button>
          </div>
        )}

        {/* CAMERA_ERROR — camera/model unavailable, recoverable */}
        {sessionState === "CAMERA_ERROR" && (
          <div className="absolute inset-0 bg-slate-900/97 flex flex-col items-center justify-center text-center p-8">
            <span className="text-5xl mb-4">📷</span>
            <h2 className="text-3xl font-bold text-white mb-2">Camera Unavailable</h2>
            <p className="text-slate-400 max-w-sm mb-8">{cameraErrorMsg}</p>
            <div className="flex gap-3">
              <button
                onClick={() => {
                  streamRef.current?.getTracks().forEach((t) => t.stop());
                  streamRef.current = null;
                  setCameraErrorMsg("");
                  setSessionStateSync("LOADING");
                }}
                className="bg-blue-600 hover:bg-blue-500 text-white font-bold px-8 py-3 rounded-xl text-lg transition-all"
              >
                Try Again
              </button>
              <button
                onClick={onGoToDashboard}
                className="bg-slate-700 hover:bg-slate-600 text-white font-bold px-8 py-3 rounded-xl text-lg transition-all"
              >
                Back to Dashboard
              </button>
            </div>
          </div>
        )}

        {/* LOADING */}
        {sessionState === "LOADING" && (
          <div className="absolute inset-0 bg-slate-900/95 flex flex-col items-center justify-center gap-4">
            <div className="w-10 h-10 border-4 border-blue-500/30 border-t-blue-500 rounded-full animate-spin" />
            <p className="text-slate-400">Starting AI Engine...</p>
          </div>
        )}

        {/* ANNOUNCING */}
        {sessionState === "ANNOUNCING" && (
          <div className="absolute inset-0 bg-slate-900/80 flex flex-col items-center justify-center text-center p-8">
            <div className="w-8 h-8 border-4 border-blue-500/30 border-t-blue-500 rounded-full animate-spin mb-6" />
            <p className="text-xl text-blue-300 max-w-sm">{feedback}</p>
          </div>
        )}

        {/* WARMUP */}
        {sessionState === "WARMUP" && (() => {
          const warmupItems = programRef.current?.warmup ?? [];
          const isTransitioning = warmupStep >= warmupItems.length;
          return (
            <div className="absolute inset-0 bg-amber-900/60 backdrop-blur-sm flex flex-col items-center justify-center text-center p-8">
              <span className="text-5xl mb-4">🔥</span>
              {isTransitioning ? (
                <>
                  <p className="text-xs font-bold text-amber-300 uppercase tracking-widest mb-4">Warmup Complete</p>
                  <h2 className="text-2xl font-bold text-white">Get ready to start!</h2>
                </>
              ) : (
                <>
                  <p className="text-xs font-bold text-amber-300 uppercase tracking-widest mb-2">
                    Warmup — Step {warmupStep + 1} of {warmupItems.length}
                  </p>
                  <h2 className="text-3xl font-bold text-white mb-4">
                    {warmupItems[warmupStep]}
                  </h2>
                  <p className="text-amber-200 mb-8">~30 seconds</p>
                  <button
                    onClick={() => setWarmupStep(s => s + 1)}
                    className="px-8 py-3 bg-amber-500 hover:bg-amber-400 text-white font-bold rounded-xl text-lg transition-all"
                  >
                    {warmupStep === warmupItems.length - 1 ? "Done ✓" : "Next →"}
                  </button>
                </>
              )}
            </div>
          );
        })()}

        {/* RPE_INPUT — temporarily disabled; re-enable by restoring the block below
        {sessionState === "RPE_INPUT" && (
          <div className="absolute inset-0 bg-slate-900/90 backdrop-blur-sm flex flex-col items-center justify-center text-center p-8">
            <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-3">Rate of Perceived Exertion</p>
            <h2 className="text-2xl font-bold text-white mb-2">How hard was that set?</h2>
            <p className="text-slate-400 mb-8 text-sm">1 = super easy · 5 = all-out max effort</p>
            <div className="flex gap-4">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  onClick={() => handleRPESelect(n)}
                  className="w-16 h-16 rounded-2xl text-2xl font-bold transition-all hover:scale-110 active:scale-95"
                  style={{
                    background: `hsl(${120 - n * 22}, 70%, 45%)`,
                    color: 'white',
                    boxShadow: `0 4px 20px hsl(${120 - n * 22}, 70%, 30%)`,
                  }}
                >
                  {n}
                </button>
              ))}
            </div>
            <div className="flex justify-between w-full max-w-xs mt-3 text-xs text-slate-500">
              <span>Easy</span><span>Moderate</span><span>Max</span>
            </div>
          </div>
        )}
        */}

        {/* WAITING_READY */}
        {sessionState === "WAITING_READY" && (() => {
          const exName = programRef.current?.exercises[currentExIndexRef.current]?.name ?? "";
          const setup = EXERCISE_SETUP[exName];
          return (
            <div className="absolute inset-0 bg-blue-900/40 backdrop-blur-sm flex flex-col items-center justify-center text-center p-8">
              {/* Current exercise label — big and obvious */}
              <div className="mb-5 bg-blue-600/70 border border-blue-400/60 rounded-2xl px-6 py-3">
                <p className="text-xs font-bold text-blue-200 uppercase tracking-widest mb-0.5">Tracking</p>
                <p className="text-3xl font-extrabold text-white">{setup?.emoji ?? "🏋️"} {exName || "Free Practice"}</p>
              </div>

              <span className="text-5xl mb-3 animate-bounce">🙌</span>
              <h2 className="text-3xl font-bold text-white mb-1">Raise Both Hands</h2>
              <p className="text-lg text-blue-200 mb-4">when you're in position to start</p>

              {/* Body detection status indicator */}
              <div className={`mb-4 px-4 py-2 rounded-full text-sm font-bold flex items-center gap-2 ${bodyDetected ? 'bg-green-500/30 border border-green-500/60 text-green-300' : 'bg-red-500/30 border border-red-500/60 text-red-300 animate-pulse'}`}>
                <span className={`w-2.5 h-2.5 rounded-full ${bodyDetected ? 'bg-green-400' : 'bg-red-400'}`} />
                {bodyDetected ? 'Body detected — raise both hands to start' : 'Body not detected — adjust your position'}
              </div>

              <div className="bg-black/40 rounded-2xl p-4 text-left max-w-xs border border-white/10">
                <p className="text-xs font-bold text-slate-300 uppercase tracking-wider mb-2">Position Tips</p>
                <ul className="text-sm text-slate-200 space-y-1.5">
                  {(setup?.tips ?? ["Position yourself so your full body is visible"]).map((tip, i) => (
                    <li key={i}>• {tip}</li>
                  ))}
                  <li>• Keep <span className="font-bold">2–3 metres</span> from the camera</li>
                  <li>• Ensure good, even lighting</li>
                </ul>
              </div>
            </div>
          );
        })()}

        {/* SWITCH LEGS — half-time of a unilateral set */}
        {sessionState === "EXERCISE_INTRO" && currentLeg === 2 && (
          <div className="absolute inset-0 bg-slate-900/80 backdrop-blur-md flex flex-col items-center justify-center text-center p-8">
            <span className="text-8xl mb-4 animate-bounce">🔄</span>
            <h2 className="text-4xl font-bold text-white mb-2">Switch Legs!</h2>
            <p className="text-lg text-amber-300">
              Now the other side —{" "}
              <span className="font-bold text-white">
                {program?.exercises[currentExIndex]?.reps ?? "—"} reps
              </span>
            </p>
            <p className="text-slate-400 mt-6 text-sm">Get set — starting in a few seconds</p>
          </div>
        )}

        {/* RESTING */}
        {sessionState === "RESTING" && (
          <div className="absolute inset-0 bg-slate-900/80 backdrop-blur-md flex flex-col items-center justify-center text-center p-8">
            <h2 className="text-3xl font-bold text-slate-300 mb-4">Rest Period</h2>
            <span className="text-9xl font-mono font-bold text-amber-400 leading-none">
              {restTimeLeft}
            </span>
            <p className="text-slate-400 mt-6 text-lg">
              Up next: <span className="text-white font-bold">
                {program?.exercises[currentExIndex]?.name}
              </span> — Set {currentSet}
            </p>
          </div>
        )}

        {/* FINISHED — show summary + save button */}
        {sessionState === "FINISHED" && (
          <div className="absolute inset-0 bg-slate-900/97 backdrop-blur-md flex flex-col items-center justify-center text-center p-6 overflow-y-auto">
            <span className="text-6xl mb-3">🏆</span>
            <h2 className="text-4xl font-bold text-white mb-1">Workout Complete!</h2>
            <p className="text-slate-400 mb-6">
              {formatDuration(elapsedSeconds)} · {totalReps} total reps
            </p>

            {sessionLogsRef.current.length > 0 && (
              <div className="bg-slate-800 rounded-2xl p-4 w-full max-w-sm mb-6 text-left border border-slate-700">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-3">
                  Session Summary
                </h3>
                <div className="space-y-2">
                  {sessionLogsRef.current.map((log, i) => (
                    <div
                      key={i}
                      className="flex justify-between items-center text-sm border-b border-slate-700 pb-2 last:border-0 last:pb-0"
                    >
                      <div>
                        <span className="text-slate-200 font-medium">{log.name}</span>
                        {log.setNumber && (
                          <span className="text-xs text-slate-500 ml-1">Set {log.setNumber}</span>
                        )}
                        {log.feedback.length > 0 && (
                          <p className="text-xs text-amber-400/80 mt-0.5">
                            ⚠ {log.feedback.join(", ")}
                          </p>
                        )}
                      </div>
                      <div className="text-right">
                        <span className="text-blue-400 font-bold block">
                          {log.reps}{log.targetReps ? ` / ${log.targetReps}` : ""} reps
                        </span>
                        {log.rpe && (
                          <span className="text-xs font-medium" style={{ color: `hsl(${120 - log.rpe * 22}, 70%, 60%)` }}>
                            RPE {log.rpe}/5
                          </span>
                        )}
                        <span className="text-slate-500 text-xs block">{formatDuration(log.durationSeconds)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <button
              onClick={saveAndExit}
              disabled={isSaving}
              className="bg-green-600 hover:bg-green-500 text-white font-bold px-10 py-4 rounded-xl text-lg transition-all shadow-lg hover:shadow-green-500/20 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSaving ? "Saving..." : "Save & Get Debrief"}
            </button>
          </div>
        )}

        {/* DEBRIEFING — AI post-session feedback */}
        {sessionState === "DEBRIEFING" && debriefResult && (
          <div className="absolute inset-0 bg-slate-900/97 backdrop-blur-md flex flex-col items-center justify-center text-center p-6 overflow-y-auto">
            <span className="text-5xl mb-3">{saveError ? "⚠️" : "🤖"}</span>
            <h2 className="text-3xl font-bold text-white mb-5">{saveError ? "Session Not Saved" : "Coach's Debrief"}</h2>

            <div className={`rounded-2xl p-5 w-full max-w-sm mb-5 text-left border ${saveError ? "bg-amber-900/30 border-amber-600/50" : "bg-slate-800 border-slate-700"}`}>
              <p className="text-slate-200 text-base leading-relaxed">{debriefResult.debrief}</p>
            </div>

            {debriefResult.adjustments.length > 0 && (
              <div className="bg-blue-900/30 rounded-2xl p-5 w-full max-w-sm mb-5 text-left border border-blue-700/50">
                <h3 className="text-xs font-bold text-blue-400 uppercase tracking-wider mb-3">
                  📈 Program Updated for Next Session
                </h3>
                <ul className="space-y-1">
                  {debriefResult.adjustments.map((adj, i) => (
                    <li key={i} className="text-sm text-blue-200">• {adj}</li>
                  ))}
                </ul>
              </div>
            )}

            <button
              onClick={onGoToDashboard}
              className="bg-green-600 hover:bg-green-500 text-white font-bold px-10 py-4 rounded-xl text-lg transition-all shadow-lg hover:shadow-green-500/20"
            >
              Back to Dashboard
            </button>
          </div>
        )}
      </div>

      {/* ── Footer: Active Set ── */}
      {sessionState === "IN_SET" && (
        <div className="min-h-[8rem] bg-slate-900 border-t border-slate-800 p-4 flex items-center justify-between z-10 gap-4">
          <div className="flex-1 min-w-0">
            {!bodyDetected && !jointsWarning && (
              <div className="inline-flex items-center gap-1.5 mb-2 bg-amber-500/20 border border-amber-500/50 px-3 py-1 rounded-lg text-amber-200 text-sm font-bold animate-pulse">
                👁 Body not in frame — step back so your full body is visible
              </div>
            )}
            {jointsWarning && (
              <div className="inline-flex items-center gap-1.5 mb-2 bg-orange-500/20 border border-orange-500/50 px-3 py-1 rounded-lg text-orange-200 text-sm font-bold animate-pulse">
                📏 {jointsWarning}
              </div>
            )}
            {detectedError && (
              <div className="inline-flex items-center gap-1.5 mb-2 bg-red-500/20 border border-red-500/50 px-3 py-1 rounded-lg text-red-200 text-sm font-bold animate-pulse">
                ⚠️ {detectedError}
              </div>
            )}
            <p className="text-lg font-medium text-blue-300 truncate">"{feedback}"</p>
            {currentExercise?.coachNotes && (
              <p className="text-xs text-amber-300/80 italic mt-1 truncate">
                💡 {currentExercise.coachNotes}
              </p>
            )}
          </div>
          <div className="flex flex-col items-center bg-slate-800 px-8 py-3 rounded-2xl border border-blue-700/50 shrink-0 min-w-[7rem]">
            <span className="text-xs font-bold text-blue-400 uppercase tracking-widest mb-0.5">
              {currentExercise?.name ?? "—"}
            </span>
            <span className="text-6xl font-bold text-white leading-none">{currentReps}</span>
            <span className="text-xs text-slate-400 mt-0.5">/ {currentExercise?.reps ?? "—"} reps</span>
            {isUnilateral(currentExercise?.name) && (
              <span className="text-xs font-bold text-amber-400 mt-1">Leg {currentLeg} of 2</span>
            )}
          </div>
        </div>
      )}

      {/* ── Footer: Passive states ── */}
      {(sessionState === "WAITING_READY" || sessionState === "RESTING") && feedback && (
        <div className="h-16 bg-slate-900 border-t border-slate-800 px-6 flex items-center z-10">
          <p className="text-slate-400 text-sm italic truncate">"{feedback}"</p>
        </div>
      )}
    </div>
  );
};
