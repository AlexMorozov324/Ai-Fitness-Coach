import { useState, useEffect } from "react";
import { SavedProgram, WorkoutProgram } from "../types";
import { api } from "../lib/api";

interface Props {
  onBack: () => void;
  onActivated: (program: WorkoutProgram) => void;
  onBuildNew: () => void;
}

export const ProgramsLibraryView = ({ onBack, onActivated, onBuildNew }: Props) => {
  const [programs, setPrograms] = useState<SavedProgram[]>([]);
  const [loading, setLoading] = useState(true);
  const [activating, setActivating] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [error, setError] = useState("");

  const load = () => {
    api.getPrograms().then((p) => { setPrograms(p); setLoading(false); }).catch(() => {
      setError("Could not load programs.");
      setLoading(false);
    });
  };

  useEffect(() => { load(); }, []);

  const handleActivate = async (id: number) => {
    setActivating(id);
    try {
      const { program } = await api.activateProgram(id);
      onActivated(program);
      load();
    } catch {
      setError("Failed to activate program.");
    } finally {
      setActivating(null);
    }
  };

  const handleDelete = async (id: number) => {
    setDeleting(id);
    try {
      await api.deleteProgram(id);
      setPrograms((prev) => prev.filter((p) => p.id !== id));
    } catch {
      setError("Failed to delete program.");
    } finally {
      setDeleting(null);
    }
  };

  return (
    <div className="min-h-screen bg-slate-900 text-white">
      <header className="bg-slate-800 p-4 border-b border-slate-700 flex items-center justify-between shadow-md">
        <button onClick={onBack} className="text-slate-400 hover:text-white font-medium transition-colors">
          &larr; Back
        </button>
        <h1 className="font-bold text-lg text-blue-400">Programs Library</h1>
        <button
          onClick={onBuildNew}
          className="text-sm bg-green-600 hover:bg-green-500 text-white font-bold px-3 py-1.5 rounded-xl transition-all"
        >
          + New
        </button>
      </header>

      <div className="max-w-2xl mx-auto p-4 md:p-6 space-y-4">
        {error && <div className="bg-red-900/40 border border-red-500/40 text-red-300 rounded-xl p-3 text-sm">{error}</div>}

        {loading ? (
          <div className="flex items-center justify-center h-40">
            <div className="w-8 h-8 border-4 border-blue-500/30 border-t-blue-500 rounded-full animate-spin" />
          </div>
        ) : programs.length === 0 ? (
          <div className="text-center py-16 text-slate-500">
            <div className="text-4xl mb-3">📋</div>
            <p className="mb-4">No saved programs yet.</p>
            <button
              onClick={onBuildNew}
              className="bg-blue-600 hover:bg-blue-500 text-white font-bold px-6 py-3 rounded-xl transition-all"
            >
              Build Your First Program
            </button>
          </div>
        ) : (
          programs.map((p) => (
            <div
              key={p.id}
              className={`bg-slate-800 rounded-2xl p-5 border transition-all ${p.isActive ? "border-green-500/60 shadow-lg shadow-green-900/20" : "border-slate-700"}`}
            >
              <div className="flex items-start justify-between gap-3 mb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-bold text-lg text-white">{p.program.workoutName}</h3>
                    {p.isActive && (
                      <span className="text-xs bg-green-500/20 text-green-300 border border-green-500/30 px-2 py-0.5 rounded-full font-medium">
                        Active
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {p.program.exercises.length} exercises · {p.program.warmup?.length ?? 0} warmup items
                    <span className="ml-2">· Updated {new Date(p.updatedAt).toLocaleDateString()}</span>
                  </p>
                </div>
                <button
                  onClick={() => handleDelete(p.id)}
                  disabled={deleting === p.id}
                  className="text-slate-600 hover:text-red-400 transition-colors text-sm disabled:opacity-50 flex-shrink-0"
                >
                  {deleting === p.id ? "..." : "Delete"}
                </button>
              </div>

              {/* Exercise list preview */}
              <div className="flex flex-wrap gap-2 mb-4">
                {p.program.exercises.map((ex, i) => (
                  <span key={i} className="bg-slate-700 text-slate-300 text-xs px-3 py-1 rounded-full">
                    {ex.name} {ex.sets}×{ex.reps}
                  </span>
                ))}
              </div>

              {!p.isActive && (
                <button
                  onClick={() => handleActivate(p.id)}
                  disabled={activating === p.id}
                  className="w-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-bold py-2.5 rounded-xl transition-all text-sm"
                >
                  {activating === p.id ? "Activating..." : "Set as Active Program"}
                </button>
              )}
            </div>
          ))
        )}

        <p className="text-center text-xs text-slate-600 pt-2">
          Programs saved by the AI Coach chat also appear here.
        </p>
      </div>
    </div>
  );
};
