import React from "react";
import { WorkoutSession, UserProfile, WorkoutProgram } from "../types";

interface DashboardViewProps {
  user: string;
  sessions: WorkoutSession[];
  profile: UserProfile | undefined;
  onStartSession: () => void;
  onLogout: () => void;
  onNavigateToProfile: () => void;
  onNavigateToChat: () => void;
}

export const DashboardView = ({
  user,
  sessions,
  profile,
  onStartSession,
  onLogout,
  onNavigateToProfile,
  onNavigateToChat,
}: DashboardViewProps) => {

  const formatDate = (iso: string) =>
    new Date(iso).toLocaleDateString(undefined, {
      weekday: "short",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });

  const formatDuration = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}m ${s}s`;
  };

  const renderProgram = (program: WorkoutProgram) => (
    <div className="space-y-4 text-slate-200">
      <h3 className="text-xl font-bold text-blue-300">{program.workoutName}</h3>

      {program.warmup?.length > 0 && (
        <div className="bg-slate-800/50 p-3 rounded-lg border border-slate-700">
          <h4 className="text-xs font-bold text-amber-400 uppercase tracking-wider mb-2">Warmup</h4>
          <ul className="list-disc pl-5 space-y-1 text-sm">
            {program.warmup.map((w, i) => <li key={i}>{w}</li>)}
          </ul>
        </div>
      )}

      <div>
        <h4 className="text-xs font-bold text-green-400 uppercase tracking-wider mb-2 mt-4">
          Main Workout
        </h4>
        <div className="space-y-3">
          {program.exercises?.map((ex, i) => (
            <div key={i} className="bg-slate-800/80 p-4 rounded-xl border border-slate-700">
              <div className="flex justify-between items-center mb-1">
                <span className="font-bold text-lg text-white">{ex.name}</span>
                <span className="bg-blue-600/20 text-blue-300 px-2 py-1 rounded text-sm font-bold">
                  {ex.sets} × {ex.reps} reps
                </span>
              </div>
              <p className="text-xs text-slate-500 mb-2">⏱ Rest: {ex.restSeconds}s</p>
              {ex.coachNotes && (
                <p className="text-sm text-amber-200/90 italic border-l-2 border-amber-500/50 pl-2">
                  💡 {ex.coachNotes}
                </p>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  const totalTime = sessions.reduce((acc, s) => acc + s.totalDurationSeconds, 0);
  const totalReps = sessions.flatMap(s => s.exercises).reduce((acc, e) => acc + e.reps, 0);

  return (
    <div className="min-h-screen bg-slate-900 text-white p-4 md:p-8">
      <div className="max-w-4xl mx-auto">

        {/* Header */}
        <header className="flex justify-between items-center mb-8 border-b border-slate-800 pb-4">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold text-blue-400">Welcome back, {user}</h1>
            <p className="text-slate-400">Ready to crush it today?</p>
          </div>
          <div className="flex gap-3 items-center">
            <button
              onClick={onNavigateToProfile}
              className="text-sm bg-slate-800 hover:bg-slate-700 border border-slate-600 px-3 py-1.5 rounded-lg transition-colors"
            >
              Edit Profile
            </button>
            <button
              onClick={onLogout}
              className="text-sm text-slate-400 hover:text-white underline"
            >
              Logout
            </button>
          </div>
        </header>

        {/* Today's Plan */}
        {profile?.currentProgram ? (
          <div className="mb-8 bg-gradient-to-br from-slate-800 to-slate-900 border border-blue-500/30 rounded-2xl p-6 shadow-xl">
            <h2 className="text-blue-400 font-bold uppercase tracking-wider text-xs mb-4 flex items-center gap-2">
              <span>📋</span> Today's Plan
            </h2>
            {renderProgram(profile.currentProgram)}
          </div>
        ) : (
          <div className="mb-8 bg-slate-800/50 border border-dashed border-slate-600 rounded-2xl p-6 text-center">
            <p className="text-slate-400 mb-3">No workout program yet.</p>
            <button
              onClick={onNavigateToProfile}
              className="text-blue-400 hover:text-blue-300 underline text-sm"
            >
              Go to Profile to generate your plan →
            </button>
          </div>
        )}

        {/* Actions + Stats */}
        <div className="grid md:grid-cols-3 gap-6 mb-8">
          {/* Start Session */}
          <div className="md:col-span-2 bg-slate-800 rounded-2xl p-6 border border-slate-700 flex flex-col items-center justify-center text-center min-h-[200px]">
            <h2 className="text-xl font-semibold mb-3">Start Session</h2>
            <p className="text-slate-400 mb-6 max-w-sm text-sm">
              {profile?.currentProgram
                ? "Your AI coach will guide you through your custom plan, track reps, and watch your form."
                : "Activate your camera for a freestyle tracking session."}
            </p>
            <button
              onClick={onStartSession}
              className="px-8 py-4 bg-green-600 hover:bg-green-500 text-white font-bold rounded-xl text-lg shadow-lg hover:shadow-green-500/25 transition-all hover:-translate-y-0.5"
            >
              Start Workout
            </button>
          </div>

          {/* Stats + Chat */}
          <div className="flex flex-col gap-4">
            <div className="bg-slate-800 rounded-2xl p-5 border border-slate-700 flex-1">
              <h3 className="text-sm font-bold text-slate-400 uppercase tracking-wider mb-4">
                All-Time Stats
              </h3>
              <div className="space-y-3">
                <div>
                  <p className="text-slate-500 text-xs">Sessions</p>
                  <p className="text-2xl font-bold">{sessions.length}</p>
                </div>
                <div>
                  <p className="text-slate-500 text-xs">Total Time</p>
                  <p className="text-2xl font-bold">{formatDuration(totalTime)}</p>
                </div>
                <div>
                  <p className="text-slate-500 text-xs">Total Reps</p>
                  <p className="text-2xl font-bold">{totalReps.toLocaleString()}</p>
                </div>
              </div>
            </div>

            <button
              onClick={onNavigateToChat}
              className="bg-blue-900/50 hover:bg-blue-800/60 border border-blue-500/30 rounded-2xl p-4 flex items-center justify-center gap-3 transition-all group"
            >
              <span className="text-2xl group-hover:scale-110 transition-transform">🤖</span>
              <span className="font-bold text-blue-200">Ask Coach AI</span>
            </button>
          </div>
        </div>

        {/* History */}
        <h2 className="text-lg font-bold mb-4 border-b border-slate-700 pb-2 flex items-center gap-2">
          <span>📅</span> Workout History
        </h2>
        {sessions.length === 0 ? (
          <div className="text-center py-12 bg-slate-800/50 rounded-xl border border-dashed border-slate-700">
            <p className="text-slate-500">No workouts recorded yet. Start your first session!</p>
          </div>
        ) : (
          <div className="space-y-4">
            {sessions.map((session) => (
              <div key={session.id} className="bg-slate-800 rounded-xl p-4 border border-slate-700">
                <div className="flex justify-between items-center mb-3">
                  <h4 className="font-semibold text-slate-200">{formatDate(session.date)}</h4>
                  <span className="bg-slate-700 px-3 py-1 rounded-full text-xs text-blue-300 font-mono">
                    {formatDuration(session.totalDurationSeconds)}
                  </span>
                </div>
                {session.exercises.length > 0 ? (
                  <div className="space-y-1.5">
                    {session.exercises.map((ex, idx) => (
                      <div
                        key={idx}
                        className="flex justify-between items-center text-sm p-2 bg-slate-900/50 rounded-lg"
                      >
                        <div>
                          <span className="font-medium text-slate-200">{ex.name}</span>
                          {ex.feedback?.length > 0 && (
                            <span className="ml-2 text-xs text-amber-400/80">
                              ⚠ {ex.feedback.join(", ")}
                            </span>
                          )}
                        </div>
                        <div className="text-right">
                          {ex.reps > 0 && (
                            <span className="text-blue-400 font-bold text-xs block">{ex.reps} reps</span>
                          )}
                          <span className="text-slate-500 font-mono text-xs">
                            {formatDuration(ex.durationSeconds)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">No exercises logged.</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
