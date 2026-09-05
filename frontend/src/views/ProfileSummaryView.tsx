import { UserProfile } from "../types";
import { MacroTiles } from "../components/MacroTiles";

interface Props {
  profile: UserProfile | undefined;
  onBack: () => void;
  onNavigateToChat: () => void;
}

const Row = ({ label, value }: { label: string; value?: string }) => (
  <div className="flex justify-between items-baseline py-2.5 border-b border-slate-700/60 last:border-0">
    <span className="text-slate-400 text-sm">{label}</span>
    <span className="text-white font-medium text-right max-w-[65%]">{value?.trim() || "—"}</span>
  </div>
);

/**
 * Read-only view of what the coach knows about you.
 *
 * The intake form runs once, at signup. After that the coach is the only editor:
 * a second form competing with it is how the two ended up disagreeing about the
 * same facts. This page shows the data and points at the chat to change it.
 */
export const ProfileSummaryView = ({ profile, onBack, onNavigateToChat }: Props) => (
  <div className="min-h-screen bg-slate-900 text-white">
    <header className="bg-slate-800 p-4 border-b border-slate-700 flex items-center justify-between shadow-md">
      <button onClick={onBack} className="text-slate-400 hover:text-white font-medium transition-colors">
        &larr; Back
      </button>
      <h1 className="font-bold text-lg text-blue-400">My Profile</h1>
      <div className="w-12" />
    </header>

    <div className="max-w-2xl mx-auto p-4 md:p-6 space-y-6">
      <div className="bg-blue-900/30 border border-blue-500/40 rounded-2xl p-4 flex items-start gap-3">
        <span className="text-2xl flex-shrink-0">🤖</span>
        <div className="flex-1">
          <p className="text-blue-200 text-sm">
            This is what your coach knows about you. To change anything — your weight, your goal,
            an injury — just tell the coach in chat and it updates automatically.
          </p>
          <button
            onClick={onNavigateToChat}
            className="mt-3 bg-blue-600 hover:bg-blue-500 text-white font-bold px-4 py-2 rounded-xl text-sm transition-all"
          >
            Talk to your coach →
          </button>
        </div>
      </div>

      <section className="bg-slate-800 rounded-2xl p-5 border border-slate-700">
        <h2 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2">About you</h2>
        <Row label="Name" value={profile?.displayName} />
        <Row label="Age" value={profile?.age} />
        <Row label="Height" value={profile?.height} />
        <Row label="Current weight" value={profile?.weight} />
        <Row label="Goal" value={profile?.goals} />
        <Row label="Injuries & medical notes" value={profile?.medicalIssues} />
        {profile?.fitnessLevel && <Row label="Experience" value={profile.fitnessLevel} />}
        {profile?.availableEquipment && <Row label="Equipment" value={profile.availableEquipment} />}
      </section>

      {profile?.aiNotes?.trim() && (
        <section className="bg-slate-800 rounded-2xl p-5 border border-slate-700">
          <h2 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2">Coach notes</h2>
          <p className="text-slate-300 text-sm leading-relaxed">{profile.aiNotes}</p>
        </section>
      )}

      {profile?.dailyCalories && (
        <section className="bg-slate-800 rounded-2xl p-5 border border-slate-700">
          <h2 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-3">Daily nutrition targets</h2>
          <MacroTiles
            calories={profile.dailyCalories}
            proteinG={profile.dailyProteinG}
            carbsG={profile.dailyCarbsG}
            fatG={profile.dailyFatG}
          />
          <p className="text-xs text-slate-500 mt-3">
            Recalculated by your coach whenever your weight, goal or program changes.
          </p>
        </section>
      )}

      {profile?.currentProgram && (
        <section className="bg-slate-800 rounded-2xl p-5 border border-slate-700">
          <h2 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2">Active program</h2>
          <p className="text-blue-300 font-bold text-lg">{profile.currentProgram.workoutName}</p>
          <p className="text-slate-400 text-sm mt-1">
            {profile.currentProgram.exercises.length} exercise
            {profile.currentProgram.exercises.length === 1 ? "" : "s"} ·{" "}
            {profile.currentProgram.exercises.map((e) => e.name).join(", ")}
          </p>
        </section>
      )}
    </div>
  </div>
);
