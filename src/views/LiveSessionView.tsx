import React, { useState, useEffect, useRef, useCallback } from "react";
import { ExerciseLog, WorkoutSession, WorkoutProgram } from "../types";
import { db } from "../lib/db";
import {
  analyzeSquat,
  analyzePushUp,
  analyzeShoulderPress,
  createExerciseState,
  getPoseRuntime,
} from "../lib/pose";

type SessionState = "LOADING" | "ANNOUNCING" | "WAITING_READY" | "IN_SET" | "RESTING" | "FINISHED";

export const LiveSessionView = ({
  userId,
  onEndSession,
}: {
  userId: string;
  onEndSession: (sessionData: WorkoutSession) => Promise<void>;
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const requestRef = useRef<number>(0);

  // --- UI State (drives re-renders) ---
  const [sessionState, setSessionState] = useState<SessionState>("LOADING");
  const [program, setProgram] = useState<WorkoutProgram | null>(null);
  const [currentExIndex, setCurrentExIndex] = useState(0);
  const [currentSet, setCurrentSet] = useState(1);
  const [currentReps, setCurrentReps] = useState(0);
  const [restTimeLeft, setRestTimeLeft] = useState(0);
  const [feedback, setFeedback] = useState("Starting AI Engine...");
  const [detectedError, setDetectedError] = useState("");
  const [sessionLogs, setSessionLogs] = useState<ExerciseLog[]>([]);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  // --- Refs (read inside rAF loop — no stale closures) ---
  const sessionStateRef = useRef<SessionState>("LOADING");
  const programRef = useRef<WorkoutProgram | null>(null);
  const currentExIndexRef = useRef(0);
  const currentSetRef = useRef(1);
  const currentRepsRef = useRef(0);
  const lastFeedbackRef = useRef("");
  const sessionLogsRef = useRef<ExerciseLog[]>([]);
  const currentSetErrorsRef = useRef<string[]>([]); // form errors this set
  const exerciseStateRef = useRef(createExerciseState());
  const sessionStartRef = useRef<number>(0);
  const setStartRef = useRef<number>(0);
  const isSavingRef = useRef(false);

  // Sync state + ref atomically
  const setSessionStateSync = (s: SessionState) => {
    sessionStateRef.current = s;
    setSessionState(s);
  };

  // --- Speech helper ---
  const speak = useCallback((text: string, onEnd?: () => void) => {
    speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = 1.0;
    utter.pitch = 1.0;
    if (onEnd) utter.onend = onEnd;
    speechSynthesis.speak(utter);
    setFeedback(text);
    lastFeedbackRef.current = text;
  }, []);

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
    return () => clearInterval(id);
  }, [sessionState]);

  // --- Set completion handler (reads refs — safe to call from rAF loop) ---
  const handleSetComplete = useCallback(() => {
    const prog = programRef.current;
    const exercise = prog?.exercises[currentExIndexRef.current];
    if (!prog || !exercise) return;

    const durationSeconds = Math.max(
      1,
      Math.round((Date.now() - setStartRef.current) / 1000)
    );

    const log: ExerciseLog = {
      name: exercise.name,
      reps: currentRepsRef.current,
      durationSeconds,
      feedback: [...currentSetErrorsRef.current],
    };
    sessionLogsRef.current = [...sessionLogsRef.current, log];
    setSessionLogs([...sessionLogsRef.current]);
    currentSetErrorsRef.current = [];

    const isLastSet = currentSetRef.current >= exercise.sets;
    const isLastExercise = currentExIndexRef.current + 1 >= prog.exercises.length;

    if (!isLastSet) {
      // More sets of this exercise
      currentSetRef.current += 1;
      setCurrentSet(currentSetRef.current);
      setRestTimeLeft(exercise.restSeconds);
      speak(`Set ${currentSetRef.current - 1} done! Rest for ${exercise.restSeconds} seconds.`);
      setSessionStateSync("RESTING");
    } else if (!isLastExercise) {
      // Move to next exercise
      currentExIndexRef.current += 1;
      setCurrentExIndex(currentExIndexRef.current);
      currentSetRef.current = 1;
      setCurrentSet(1);
      const nextEx = prog.exercises[currentExIndexRef.current];
      setRestTimeLeft(60);
      speak(`${exercise.name} complete! Next up: ${nextEx.name}. Rest 60 seconds.`);
      setSessionStateSync("RESTING");
    } else {
      // All done
      speak("Workout complete! You absolutely crushed it today.", () => {
        setSessionStateSync("FINISHED");
      });
    }
  }, [speak]);

  // --- Save & exit ---
  const saveAndExit = useCallback(async () => {
    if (isSavingRef.current) return;
    isSavingRef.current = true;
    cancelAnimationFrame(requestRef.current);
    speechSynthesis.cancel();
    const totalDurationSeconds =
      sessionStartRef.current > 0
        ? Math.round((Date.now() - sessionStartRef.current) / 1000)
        : 0;
    await onEndSession({
      id: crypto.randomUUID(),
      userId,
      date: new Date().toISOString(),
      totalDurationSeconds,
      exercises: sessionLogsRef.current,
    });
  }, [userId, onEndSession]);

  // --- 1. Init: camera + MediaPipe ---
  useEffect(() => {
    const init = async () => {
      const p = await db.getProfile(userId);
      if (p?.currentProgram) {
        programRef.current = p.currentProgram;
        setProgram(p.currentProgram);
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play();
        }
        await getPoseRuntime();
        setSessionStateSync("ANNOUNCING");
      } catch {
        speak("Camera access denied. Please allow camera access and refresh the page.");
        setSessionStateSync("WAITING_READY");
      }
    };
    init();
    return () => {
      cancelAnimationFrame(requestRef.current);
      speechSynthesis.cancel();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  // --- 2. Announce program → start detection loop ---
  useEffect(() => {
    if (sessionState !== "ANNOUNCING") return;
    const prog = programRef.current;
    const intro = prog?.exercises.length
      ? `Welcome to ${prog.workoutName}. Today: ${prog.exercises.length} exercise${prog.exercises.length > 1 ? "s" : ""}. Starting with ${prog.exercises[0].name}, ${prog.exercises[0].sets} sets of ${prog.exercises[0].reps}. Raise both hands when you're ready!`
      : "No program loaded. Raise your hands to start free practice.";

    speak(intro, () => {
      sessionStartRef.current = Date.now();
      setSessionStateSync("WAITING_READY");
      startDetectionLoop();
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionState]);

  // --- 3. Rest countdown ---
  useEffect(() => {
    if (sessionState !== "RESTING" || restTimeLeft <= 0) return;
    const id = setTimeout(() => setRestTimeLeft(r => r - 1), 1000);
    return () => clearTimeout(id);
  }, [sessionState, restTimeLeft]);

  useEffect(() => {
    if (sessionState !== "RESTING" || restTimeLeft > 0) return;
    const nextEx = programRef.current?.exercises[currentExIndexRef.current];
    speak(
      `Rest over! Set ${currentSetRef.current} of ${nextEx?.name ?? "Free Practice"}. Raise your hands to begin.`,
      () => setSessionStateSync("WAITING_READY")
    );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restTimeLeft, sessionState]);

  // --- 4. Core detection loop (all reads via refs — zero stale closures) ---
  const startDetectionLoop = () => {
    const detectFrame = async () => {
      const state = sessionStateRef.current;
      if (state === "FINISHED" || state === "LOADING" || state === "ANNOUNCING") return;

      const video = videoRef.current;
      if (!video || video.readyState < 2) {
        requestRef.current = requestAnimationFrame(detectFrame);
        return;
      }

      const { landmarker } = await getPoseRuntime();
      const results = landmarker.detectForVideo(video, performance.now());

      if (results.landmarks?.length) {
        const pose = results.landmarks[0];
        const [lw, rw, ls, rs] = [pose[15], pose[16], pose[11], pose[12]];
        const handsUp = lw.y < ls.y && rw.y < rs.y;

        if (state === "WAITING_READY" && handsUp) {
          setStartRef.current = Date.now();
          exerciseStateRef.current = createExerciseState();
          currentRepsRef.current = 0;
          setCurrentReps(0);
          setDetectedError("");
          speak("Let's go!");
          setSessionStateSync("IN_SET");
        }

        if (state === "IN_SET") {
          const prog = programRef.current;
          const exName = prog?.exercises[currentExIndexRef.current]?.name ?? "Squat";

          const analysis =
            exName === "PushUp"
              ? analyzePushUp(pose, exerciseStateRef.current)
              : exName === "ShoulderPress"
              ? analyzeShoulderPress(pose, exerciseStateRef.current)
              : analyzeSquat(pose, exerciseStateRef.current);

          if (analysis.reps > currentRepsRef.current) {
            currentRepsRef.current = analysis.reps;
            setCurrentReps(analysis.reps);
            speak(String(analysis.reps));
            const target = prog?.exercises[currentExIndexRef.current]?.reps ?? 10;
            if (analysis.reps >= target) handleSetComplete();
          } else if (analysis.feedback && analysis.feedback !== lastFeedbackRef.current) {
            speak(analysis.feedback);
          }

          if (analysis.detectedError) {
            setDetectedError(analysis.detectedError);
            if (!currentSetErrorsRef.current.includes(analysis.detectedError)) {
              currentSetErrorsRef.current.push(analysis.detectedError);
            }
          } else {
            setDetectedError("");
          }
        }
      }

      requestRef.current = requestAnimationFrame(detectFrame);
    };

    detectFrame();
  };

  // --- Helpers ---
  const formatDuration = (s: number) => `${Math.floor(s / 60)}m ${s % 60}s`;
  const currentExercise = program?.exercises[currentExIndex];
  const totalReps = sessionLogs.reduce((sum, l) => sum + l.reps, 0);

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
        {sessionState !== "FINISHED" && (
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
          className="absolute inset-0 w-full h-full object-cover scale-x-[-1]"
          playsInline
          muted
        />
        <canvas
          ref={canvasRef}
          className="absolute inset-0 w-full h-full object-cover scale-x-[-1]"
        />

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

        {/* WAITING_READY */}
        {sessionState === "WAITING_READY" && (
          <div className="absolute inset-0 bg-blue-900/40 backdrop-blur-sm flex flex-col items-center justify-center text-center p-8">
            <span className="text-6xl mb-4 animate-bounce">🙌</span>
            <h2 className="text-4xl font-bold text-white mb-2">Raise Both Hands</h2>
            <p className="text-xl text-blue-200">when you're in position to start</p>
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

        {/* FINISHED */}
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
                        {log.feedback.length > 0 && (
                          <p className="text-xs text-amber-400/80 mt-0.5">
                            ⚠ {log.feedback.join(", ")}
                          </p>
                        )}
                      </div>
                      <div className="text-right">
                        <span className="text-blue-400 font-bold block">{log.reps} reps</span>
                        <span className="text-slate-500 text-xs">{formatDuration(log.durationSeconds)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <button
              onClick={saveAndExit}
              className="bg-green-600 hover:bg-green-500 text-white font-bold px-10 py-4 rounded-xl text-lg transition-all shadow-lg hover:shadow-green-500/20"
            >
              Save & Return to Dashboard
            </button>
          </div>
        )}
      </div>

      {/* ── Footer: Active Set ── */}
      {sessionState === "IN_SET" && (
        <div className="min-h-[8rem] bg-slate-900 border-t border-slate-800 p-4 flex items-center justify-between z-10 gap-4">
          <div className="flex-1 min-w-0">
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
          <div className="flex flex-col items-center bg-slate-800 px-8 py-3 rounded-2xl border border-slate-700 shrink-0">
            <span className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-1">
              Reps
            </span>
            <span className="text-6xl font-bold text-white leading-none">{currentReps}</span>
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
