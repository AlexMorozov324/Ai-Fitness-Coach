import React, { useState, useEffect, useRef } from "react";
import { ExerciseLog, WorkoutSession, UserProfile, WorkoutProgram } from "../types";
import { db } from "../lib/db";
import {
  analyzeSquat,
  analyzePushUp,
  analyzeShoulderPress,
  createExerciseState,
  getPoseRuntime
} from "../lib/pose";

// The phases of our AI Coach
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

  // --- Coach State Machine ---
  const [sessionState, setSessionState] = useState<SessionState>("LOADING");
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [program, setProgram] = useState<WorkoutProgram | null>(null);
  
  // --- Workout Progress ---
  const [currentExIndex, setCurrentExIndex] = useState(0);
  const [currentSet, setCurrentSet] = useState(1);
  const [restTimeLeft, setRestTimeLeft] = useState(0);
  const [sessionLogs, setSessionLogs] = useState<ExerciseLog[]>([]);

  // --- Real-time Tracking ---
  const [currentReps, setCurrentReps] = useState(0);
  const [feedback, setFeedback] = useState("Loading AI Engine...");
  const [detectedError, setDetectedError] = useState("");
  const exerciseStateRef = useRef(createExerciseState());

  // 1. Initialize Video & Load Profile
  useEffect(() => {
    const init = async () => {
      const p = await db.getProfile(userId);
      setProfile(p || null);
      if (p?.currentProgram) {
        setProgram(p.currentProgram);
      }
      
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play();
        }
        await getPoseRuntime(); // Warm up MediaPipe
        setSessionState("ANNOUNCING");
      } catch (err) {
        setFeedback("Camera access denied.");
      }
    };
    init();

    return () => {
      cancelAnimationFrame(requestRef.current);
      speechSynthesis.cancel();
    };
  }, [userId]);

  // 2. Speech Helper
  const speak = (text: string, onEnd?: () => void) => {
    speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 1.0;
    utterance.pitch = 1.0;
    if (onEnd) utterance.onend = onEnd;
    speechSynthesis.speak(utterance);
    setFeedback(text);
  };

  // 3. State Machine Controller
  useEffect(() => {
    if (sessionState === "ANNOUNCING") {
      if (program && program.exercises.length > 0) {
        const intro = `Welcome to ${program.workoutName}. Today we have ${program.exercises.length} exercises. First up is ${program.exercises[0].name} for ${program.exercises[0].sets} sets of ${program.exercises[0].reps}. Raise both hands above your head when you are in position and ready to begin!`;
        speak(intro, () => setSessionState("WAITING_READY"));
      } else {
        speak("No program found. Switch to free practice mode by raising your hands.", () => setSessionState("WAITING_READY"));
      }
    }

    if (sessionState === "RESTING") {
      if (restTimeLeft > 0) {
        const timer = setTimeout(() => setRestTimeLeft(r => r - 1), 1000);
        return () => clearTimeout(timer);
      } else {
        const nextEx = program?.exercises[currentExIndex];
        speak(`Rest over! Get ready for set ${currentSet} of ${nextEx?.name || "Free Practice"}. Raise your hands to start.`, 
          () => setSessionState("WAITING_READY")
        );
      }
    }
  }, [sessionState, restTimeLeft, program, currentExIndex, currentSet]);

  // 4. Video Analysis Loop
  useEffect(() => {
    if (sessionState === "LOADING" || sessionState === "ANNOUNCING" || sessionState === "FINISHED") return;

    const detectFrame = async () => {
      if (!videoRef.current || !canvasRef.current) return;
      const video = videoRef.current;
      if (video.readyState < 2) {
        requestRef.current = requestAnimationFrame(detectFrame);
        return;
      }

      const { landmarker } = await getPoseRuntime();
      const startTimeMs = performance.now();
      const results = landmarker.detectForVideo(video, startTimeMs);

      if (results.landmarks && results.landmarks.length > 0) {
        const pose = results.landmarks[0];

        // Gesture: Hands Above Head (Wrists Y < Shoulders Y)
        const leftWrist = pose[15];
        const rightWrist = pose[16];
        const leftShoulder = pose[11];
        const rightShoulder = pose[12];

        const handsUp = leftWrist.y < leftShoulder.y && rightWrist.y < rightShoulder.y;

        if (sessionState === "WAITING_READY" && handsUp) {
           speak("Let's go! I'm tracking.");
           setSessionState("IN_SET");
           exerciseStateRef.current = createExerciseState(); // Reset math for new set
           setCurrentReps(0);
        }

        if (sessionState === "IN_SET") {
           const exName = program?.exercises[currentExIndex]?.name || "Squat";
           let analysis;

           // Dynamically route to the correct tracking math
           if (exName === "PushUp") {
               analysis = analyzePushUp(pose, exerciseStateRef.current);
           } else if (exName === "ShoulderPress") {
               analysis = analyzeShoulderPress(pose, exerciseStateRef.current);
           } else {
               analysis = analyzeSquat(pose, exerciseStateRef.current);
           }
           
           if (analysis.reps > currentReps) {
              setCurrentReps(analysis.reps);
              speak(analysis.reps.toString());
              
              // Check if Target Reps Reached
              const targetReps = program?.exercises[currentExIndex]?.reps || 10;
              if (analysis.reps >= targetReps) {
                 handleSetComplete();
              }
           } else if (analysis.feedback && analysis.feedback !== feedback) {
              speak(analysis.feedback);
           }
           setDetectedError(analysis.detectedError);
        }
      }

      requestRef.current = requestAnimationFrame(detectFrame);
    };

    detectFrame();
    return () => cancelAnimationFrame(requestRef.current);
  }, [sessionState, currentReps, currentExIndex, program]);

  // 5. Progression Logic
  const handleSetComplete = () => {
    if (!program || !program.exercises[currentExIndex]) return;
    const currentExercise = program.exercises[currentExIndex];
    
    // Log it
    setSessionLogs(prev => [...prev, {
      name: currentExercise.name,
      reps: currentExercise.reps,
      durationSeconds: 0, // Simplified for now
      feedback: []
    }]);

    if (currentSet < currentExercise.sets) {
      // Next Set
      setCurrentSet(s => s + 1);
      setRestTimeLeft(currentExercise.restSeconds);
      speak(`Great set! Rest for ${currentExercise.restSeconds} seconds.`);
      setSessionState("RESTING");
    } else if (currentExIndex + 1 < program.exercises.length) {
      // Next Exercise
      setCurrentExIndex(i => i + 1);
      setCurrentSet(1);
      const nextEx = program.exercises[currentExIndex + 1];
      setRestTimeLeft(60); // 1 min transition
      speak(`Exercise complete! Next up is ${nextEx.name}. Take a 60 second rest.`);
      setSessionState("RESTING");
    } else {
      // Workout Complete
      speak("Workout complete! You crushed it today. Saving your session.", () => {
        setSessionState("FINISHED");
        saveAndExit();
      });
    }
  };

  const saveAndExit = async () => {
    const sessionData: WorkoutSession = {
      id: crypto.randomUUID(),
      userId,
      date: new Date().toISOString(),
      totalDurationSeconds: 120, // Example placeholder
      exercises: sessionLogs
    };
    await onEndSession(sessionData);
  };

  return (
    <div className="relative h-screen w-full bg-slate-900 overflow-hidden flex flex-col">
      {/* Header Info */}
      <div className="absolute top-0 w-full z-10 p-6 bg-gradient-to-b from-black/80 to-transparent flex justify-between items-start">
        <div>
          <h2 className="text-2xl font-bold text-white mb-1">
            {program ? program.exercises[currentExIndex]?.name : "Free Practice"}
          </h2>
          {program && sessionState !== "LOADING" && (
            <div className="flex gap-3 text-sm font-bold">
               <span className="bg-blue-600/80 text-white px-3 py-1 rounded-full">
                 Set {currentSet} of {program.exercises[currentExIndex]?.sets}
               </span>
               <span className="bg-green-600/80 text-white px-3 py-1 rounded-full">
                 Target: {program.exercises[currentExIndex]?.reps} Reps
               </span>
            </div>
          )}
        </div>
        <button onClick={saveAndExit} className="bg-red-500/80 hover:bg-red-500 text-white px-4 py-2 rounded-xl font-bold backdrop-blur-md transition-all">
          End Early
        </button>
      </div>

      {/* Video Feed */}
      <div className="flex-1 relative flex items-center justify-center bg-black">
        <video ref={videoRef} className="absolute inset-0 w-full h-full object-cover transform scale-x-[-1]" playsInline muted />
        <canvas ref={canvasRef} className="absolute inset-0 w-full h-full object-cover transform scale-x-[-1]" />
        
        {/* Overlay States */}
        {sessionState === "WAITING_READY" && (
          <div className="absolute inset-0 bg-blue-900/40 backdrop-blur-sm flex flex-col items-center justify-center text-center p-8 animate-pulse">
             <span className="text-6xl mb-4">🙌</span>
             <h2 className="text-4xl font-bold text-white mb-2">Raise Both Hands</h2>
             <p className="text-xl text-blue-200">when you are in position to start tracking</p>
          </div>
        )}

        {sessionState === "RESTING" && (
          <div className="absolute inset-0 bg-slate-900/80 backdrop-blur-md flex flex-col items-center justify-center text-center p-8">
             <h2 className="text-3xl font-bold text-slate-300 mb-4">Rest Period</h2>
             <span className="text-8xl font-mono font-bold text-amber-400">{restTimeLeft}</span>
             <p className="text-xl text-slate-400 mt-4">Shake it out.</p>
          </div>
        )}
      </div>

      {/* Footer Dashboard */}
      <div className="h-32 bg-slate-900 border-t border-slate-800 p-6 flex items-center justify-between z-10">
        <div className="flex-1">
          {detectedError && (
             <div className="inline-block mb-1 bg-red-500/20 border border-red-500/50 px-3 py-1 rounded text-red-200 text-sm font-bold animate-pulse">
               ⚠️ {detectedError}
             </div>
          )}
          <p className="text-xl font-medium text-blue-300">"{feedback}"</p>
        </div>
        
        {sessionState === "IN_SET" && (
          <div className="flex flex-col items-center bg-slate-800 px-8 py-3 rounded-2xl border border-slate-700">
            <span className="text-sm font-bold text-slate-400 uppercase tracking-wider mb-1">Reps</span>
            <span className="text-5xl font-bold text-white leading-none">{currentReps}</span>
          </div>
        )}
      </div>
    </div>
  );
};