import React, { useState } from "react";
import { WorkoutSession, UserProfile, WorkoutProgram } from "../types";
import { formatDateTime, formatDuration } from "../lib/format";
import { MacroTiles } from "../components/MacroTiles";

const SESSIONS_PER_PAGE = 10;

interface DashboardViewProps {
  user: string;
  sessions: WorkoutSession[];
  profile: UserProfile | undefined;
  onStartSession: () => void;
  onLogout: () => void;
  onNavigateToProfile: () => void;
  onNavigateToChat: () => void;
  onNavigateToAnalytics: () => void;
  onNavigateToProgramBuilder: () => void;
  onNavigateToPrograms: () => void;
}

export const DashboardView = ({
  user,
  sessions,
  profile,
  onStartSession,
  onLogout,
  onNavigateToProfile,
  onNavigateToChat,
  onNavigateToAnalytics,
  onNavigateToProgramBuilder,
  onNavigateToPrograms,
}: DashboardViewProps) => {

  const isDeloadDue = (() => {
    const startDate = profile?.programStartDate;
    if (!startDate) return false;
    const weeks = (Date.now() - new Date(startDate).getTime()) / (1000 * 60 * 60 * 24 * 7);
    return weeks >= 4;
  })();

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

  // History is paged so a long training log doesn't turn the dashboard into an
  // endless scroll. Sessions arrive newest-first from the API.
  const [historyPage, setHistoryPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(sessions.length / SESSIONS_PER_PAGE));
  // Clamp rather than store: deleting sessions can leave the page index past the end.
  const currentPage = Math.min(historyPage, pageCount - 1);
  const firstOnPage = currentPage * SESSIONS_PER_PAGE;
  const visibleSessions = sessions.slice(firstOnPage, firstOnPage + SESSIONS_PER_PAGE);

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
              My Profile
            </button>
            <button
              onClick={onLogout}
              className="text-sm text-slate-400 hover:text-white underline"
            >
              Logout
            </button>
          </div>
        </header>

        {/* Deload Banner */}
        {isDeloadDue && (
          <div className="mb-6 bg-amber-900/30 border border-amber-500/40 rounded-2xl p-4 flex items-start gap-3">
            <span className="text-2xl flex-shrink-0">🔄</span>
            <div>
              <p className="font-bold text-amber-300">Time for a Deload Week</p>
              <p className="text-sm text-amber-200/80 mt-0.5">
                You've been on the same program for 4+ weeks. A deload week (lighter weights, same movements) will help you recover and come back stronger. Ask your AI Coach for a deload plan.
              </p>
            </div>
          </div>
        )}

        {/* Today's Plan */}
        {profile?.currentProgram ? (
          <div className="mb-8 bg-gradient-to-br from-slate-800 to-slate-900 border border-blue-500/30 rounded-2xl p-6 shadow-xl">
            <h2 className="text-blue-400 font-bold uppercase tracking-wider text-xs mb-4 flex items-center gap-2">
              <span>📋</span> Today's Plan
            </h2>
            {renderProgram(profile.currentProgram)}

            {/* Nutrition targets — shown inline below the program */}
            {profile.dailyCalories && (
              <div className="mt-5 pt-4 border-t border-slate-700">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-3">Daily Nutrition Targets</h3>
                <MacroTiles
                  calories={profile.dailyCalories}
                  proteinG={profile.dailyProteinG}
                  carbsG={profile.dailyCarbsG}
                  fatG={profile.dailyFatG}
                />
                <p className="text-xs text-slate-600 mt-2">AI-calculated based on your profile & program intensity</p>
              </div>
            )}
          </div>
        ) : (
          <div className="mb-8 bg-slate-800/50 border border-dashed border-slate-600 rounded-2xl p-6 text-center">
            <p className="text-slate-400 mb-3">No workout program yet.</p>
            <button
              onClick={onNavigateToChat}
              className="text-blue-400 hover:text-blue-300 underline text-sm"
            >
              Ask your coach to build one →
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
                : "You'll need a workout program first — ask your AI coach for one, or build it yourself."}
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
            <button
              onClick={onNavigateToAnalytics}
              className="bg-purple-900/50 hover:bg-purple-800/60 border border-purple-500/30 rounded-2xl p-4 flex items-center justify-center gap-3 transition-all group"
            >
              <span className="text-2xl group-hover:scale-110 transition-transform">📊</span>
              <span className="font-bold text-purple-200">Progress & Analytics</span>
            </button>
            <button
              onClick={onNavigateToProgramBuilder}
              className="bg-green-900/50 hover:bg-green-800/60 border border-green-500/30 rounded-2xl p-4 flex items-center justify-center gap-3 transition-all group"
            >
              <span className="text-2xl group-hover:scale-110 transition-transform">✏️</span>
              <span className="font-bold text-green-200">Edit Program</span>
            </button>
            <button
              onClick={onNavigateToPrograms}
              className="bg-slate-800 hover:bg-slate-700 border border-slate-600 rounded-2xl p-4 flex items-center justify-center gap-3 transition-all group"
            >
              <span className="text-2xl group-hover:scale-110 transition-transform">📚</span>
              <span className="font-bold text-slate-200">Programs Library</span>
            </button>
          </div>
        </div>

        {/* History */}
        <div className="flex items-center justify-between mb-4 border-b border-slate-700 pb-2">
          <h2 className="text-lg font-bold flex items-center gap-2">
            <span>📅</span> Workout History
          </h2>
          {sessions.length > 0 && (
            <span className="text-xs text-slate-500">
              {sessions.length} session{sessions.length === 1 ? "" : "s"}
            </span>
          )}
        </div>

        {sessions.length === 0 ? (
          <div className="text-center py-12 bg-slate-800/50 rounded-xl border border-dashed border-slate-700">
            <p className="text-slate-500">No workouts recorded yet. Start your first session!</p>
          </div>
        ) : (
          <div className="bg-slate-800 rounded-xl border border-slate-700 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wider text-slate-500 border-b border-slate-700">
                    <th className="px-4 py-3 font-bold">Date</th>
                    <th className="px-4 py-3 font-bold">Program</th>
                    <th className="px-4 py-3 font-bold">Exercises</th>
                    <th className="px-4 py-3 font-bold text-right">Reps</th>
                    <th className="px-4 py-3 font-bold text-right">Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleSessions.map((session) => (
                    <tr key={session.id} className="border-b border-slate-700/50 last:border-0 hover:bg-slate-700/20">
                      <td className="px-4 py-3 text-slate-200 whitespace-nowrap">
                        {formatDateTime(session.date)}
                      </td>
                      <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                        {session.programName || "—"}
                      </td>
                      <td className="px-4 py-3 text-slate-300">
                        {session.exercises.length === 0 ? (
                          <span className="text-slate-600">No exercises logged</span>
                        ) : (
                          <div className="flex flex-wrap gap-x-3 gap-y-1">
                            {session.exercises.map((ex, i) => (
                              <span key={i} className="whitespace-nowrap">
                                {ex.name}{" "}
                                <span className="text-blue-400 font-medium">{ex.reps}</span>
                                {ex.feedback?.length > 0 && (
                                  <span className="text-amber-400/80" title={ex.feedback.join(", ")}> ⚠</span>
                                )}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-blue-400 whitespace-nowrap">
                        {session.exercises.reduce((sum, ex) => sum + ex.reps, 0)}
                      </td>
                      <td className="px-4 py-3 text-right text-slate-400 font-mono whitespace-nowrap">
                        {formatDuration(session.totalDurationSeconds)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {pageCount > 1 && (
              <div className="flex items-center justify-between px-4 py-3 border-t border-slate-700 bg-slate-800/60">
                <button
                  onClick={() => setHistoryPage(currentPage - 1)}
                  disabled={currentPage === 0}
                  className="px-3 py-1.5 rounded-lg text-sm font-medium bg-slate-700 hover:bg-slate-600 disabled:opacity-40 disabled:hover:bg-slate-700 disabled:cursor-not-allowed transition-colors"
                >
                  ← Back
                </button>
                <span className="text-xs text-slate-500">
                  Showing {firstOnPage + 1}–{firstOnPage + visibleSessions.length} of {sessions.length}
                  <span className="mx-2 text-slate-700">·</span>
                  Page {currentPage + 1} of {pageCount}
                </span>
                <button
                  onClick={() => setHistoryPage(currentPage + 1)}
                  disabled={currentPage >= pageCount - 1}
                  className="px-3 py-1.5 rounded-lg text-sm font-medium bg-slate-700 hover:bg-slate-600 disabled:opacity-40 disabled:hover:bg-slate-700 disabled:cursor-not-allowed transition-colors"
                >
                  Next →
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
