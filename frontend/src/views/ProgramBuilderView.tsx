import { useState } from "react";
import { WorkoutProgram, UserProfile } from "../types";
import { api } from "../lib/api";

// Must stay in sync with EXERCISE_ANALYZERS in LiveSessionView.tsx — these are
// the only exercises the camera can track.
const AVAILABLE_EXERCISES = ["Squat", "PushUp", "ShoulderPress", "Lunge", "BicepCurl", "LateralRaise", "TricepDip"] as const;

interface Props {
  profile: UserProfile | undefined;
  onSaved: (program: WorkoutProgram) => void;
  onBack: () => void;
}

const defaultExercise = () => ({
  name: "Squat" as string,
  sets: 3,
  reps: 10,
  restSeconds: 60,
  coachNotes: "",
});

export const ProgramBuilderView = ({ profile, onSaved, onBack }: Props) => {
  const existing = profile?.currentProgram;

  const [workoutName, setWorkoutName] = useState(existing?.workoutName ?? "My Program");
  const [warmup, setWarmup] = useState<string[]>(existing?.warmup ?? ["Arm Circles", "Hip Rotations"]);
  const [exercises, setExercises] = useState(
    existing?.exercises?.length
      ? existing.exercises.map((e) => ({ ...e }))
      : [defaultExercise()]
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const updateExercise = (i: number, field: string, value: string | number) => {
    setExercises((prev) => prev.map((ex, idx) => idx === i ? { ...ex, [field]: value } : ex));
  };

  const addExercise = () => setExercises((prev) => [...prev, defaultExercise()]);
  const removeExercise = (i: number) => setExercises((prev) => prev.filter((_, idx) => idx !== i));

  const updateWarmup = (i: number, value: string) => {
    setWarmup((prev) => prev.map((w, idx) => idx === i ? value : w));
  };
  const addWarmup = () => setWarmup((prev) => [...prev, ""]);
  const removeWarmup = (i: number) => setWarmup((prev) => prev.filter((_, idx) => idx !== i));

  const handleSave = async () => {
    if (!workoutName.trim()) { setError("Workout name is required."); return; }
    if (exercises.length === 0) { setError("Add at least one exercise."); return; }
    setError("");
    setSaving(true);

    const program: WorkoutProgram = {
      workoutName: workoutName.trim(),
      warmup: warmup.filter((w) => w.trim()),
      exercises: exercises.map((e) => ({
        name: e.name,
        sets: Number(e.sets),
        reps: Number(e.reps),
        restSeconds: Number(e.restSeconds),
        coachNotes: e.coachNotes || "",
      })),
    };

    try {
      await api.saveProfile({
        ...profile!,
        currentProgram: program,
        lastAnalysisDate: new Date().toISOString(),
      });
      onSaved(program);
    } catch {
      setError("Failed to save. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-900 text-white">
      <header className="bg-slate-800 p-4 border-b border-slate-700 flex items-center justify-between shadow-md">
        <button onClick={onBack} className="text-slate-400 hover:text-white font-medium transition-colors">
          &larr; Back
        </button>
        <h1 className="font-bold text-lg text-blue-400">Program Builder</h1>
        <button
          onClick={handleSave}
          disabled={saving}
          className="bg-green-600 hover:bg-green-500 disabled:opacity-50 text-white font-bold px-4 py-2 rounded-xl text-sm transition-all"
        >
          {saving ? "Saving..." : "Save Program"}
        </button>
      </header>

      <div className="max-w-2xl mx-auto p-4 md:p-6 space-y-6">
        {error && <div className="bg-red-900/40 border border-red-500/40 text-red-300 rounded-xl p-3 text-sm">{error}</div>}

        {/* Program Name */}
        <div className="bg-slate-800 rounded-2xl p-5 border border-slate-700">
          <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-2">Program Name</label>
          <input
            value={workoutName}
            onChange={(e) => setWorkoutName(e.target.value)}
            className="w-full bg-slate-900 border border-slate-600 rounded-xl px-4 py-3 text-white placeholder-slate-500 outline-none focus:ring-2 focus:ring-blue-500 text-lg font-semibold"
            placeholder="e.g. Push Day, Full Body Blast..."
          />
        </div>

        {/* Warmup */}
        <div className="bg-slate-800 rounded-2xl p-5 border border-slate-700">
          <div className="flex justify-between items-center mb-3">
            <h2 className="text-xs font-bold text-amber-400 uppercase tracking-wider">🔥 Warmup Exercises</h2>
            <button onClick={addWarmup} className="text-xs bg-amber-600/30 hover:bg-amber-600/50 text-amber-300 px-3 py-1.5 rounded-lg transition-all">+ Add</button>
          </div>
          <div className="space-y-2">
            {warmup.map((w, i) => (
              <div key={i} className="flex gap-2">
                <input
                  value={w}
                  onChange={(e) => updateWarmup(i, e.target.value)}
                  className="flex-1 bg-slate-900 border border-slate-600 rounded-xl px-3 py-2 text-white outline-none focus:ring-2 focus:ring-amber-500 text-sm"
                  placeholder="e.g. Arm Circles, Hip Rotations..."
                />
                <button onClick={() => removeWarmup(i)} className="text-slate-500 hover:text-red-400 px-2 transition-colors">✕</button>
              </div>
            ))}
            {warmup.length === 0 && <p className="text-slate-500 text-sm">No warmup — click Add to include one.</p>}
          </div>
        </div>

        {/* Exercises */}
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <h2 className="text-xs font-bold text-green-400 uppercase tracking-wider">💪 Main Exercises</h2>
            <button onClick={addExercise} className="text-xs bg-green-600/30 hover:bg-green-600/50 text-green-300 px-3 py-1.5 rounded-lg transition-all">+ Add Exercise</button>
          </div>

          {exercises.map((ex, i) => (
            <div key={i} className="bg-slate-800 rounded-2xl p-5 border border-slate-700">
              <div className="flex justify-between items-center mb-4">
                <span className="text-slate-400 text-sm font-medium">Exercise {i + 1}</span>
                {exercises.length > 1 && (
                  <button onClick={() => removeExercise(i)} className="text-slate-500 hover:text-red-400 text-sm transition-colors">Remove</button>
                )}
              </div>

              {/* Exercise name */}
              <div className="mb-4">
                <label className="block text-xs text-slate-500 mb-1.5">Exercise</label>
                <div className="flex gap-2 flex-wrap">
                  {AVAILABLE_EXERCISES.map((name) => (
                    <button
                      key={name}
                      onClick={() => updateExercise(i, "name", name)}
                      className={`px-4 py-2 rounded-xl text-sm font-medium transition-all ${ex.name === name ? "bg-blue-600 text-white" : "bg-slate-700 text-slate-300 hover:bg-slate-600"}`}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              </div>

              {/* Sets / Reps / Rest */}
              <div className="grid grid-cols-3 gap-3 mb-4">
                {[
                  { label: "Sets", field: "sets", min: 1, max: 10 },
                  { label: "Reps", field: "reps", min: 1, max: 50 },
                  { label: "Rest (s)", field: "restSeconds", min: 10, max: 300 },
                ].map(({ label, field, min, max }) => (
                  <div key={field}>
                    <label className="block text-xs text-slate-500 mb-1.5">{label}</label>
                    <input
                      type="number"
                      min={min}
                      max={max}
                      value={(ex as Record<string, number | string>)[field]}
                      onChange={(e) => updateExercise(i, field, Number(e.target.value))}
                      className="w-full bg-slate-900 border border-slate-600 rounded-xl px-3 py-2.5 text-white text-center font-bold outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                ))}
              </div>

              {/* Coach Notes */}
              <div>
                <label className="block text-xs text-slate-500 mb-1.5">Coach Notes</label>
                <input
                  value={ex.coachNotes}
                  onChange={(e) => updateExercise(i, "coachNotes", e.target.value)}
                  className="w-full bg-slate-900 border border-slate-600 rounded-xl px-3 py-2 text-white placeholder-slate-600 outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                  placeholder="e.g. Keep core tight, don't lock knees..."
                />
              </div>
            </div>
          ))}
        </div>

        <button
          onClick={handleSave}
          disabled={saving}
          className="w-full bg-green-600 hover:bg-green-500 disabled:opacity-50 text-white font-bold py-4 rounded-2xl text-lg transition-all"
        >
          {saving ? "Saving..." : "💾 Save Program"}
        </button>
      </div>
    </div>
  );
};
