import React, { useState } from "react";
import { UserProfile } from "../types";

interface ProfileViewProps {
  user: string;
  initialProfile: UserProfile | undefined;
  onSave: (profile: UserProfile) => void;
  onBack: () => void;
  isAnalyzing: boolean;
}

export const ProfileView = ({ user, initialProfile, onSave, onBack, isAnalyzing }: ProfileViewProps) => {
  const [formData, setFormData] = useState<Partial<UserProfile>>({
    displayName: user,
    age: "",
    weight: "",
    fitnessLevel: "Beginner",
    medicalIssues: "",
    availableEquipment: "Bodyweight only",
    timeCommitment: "",
    goals: "",
    ...initialProfile
  });

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const profile: UserProfile = {
      userId: user,
      displayName: formData.displayName || user,
      age: formData.age || "",
      weight: formData.weight || "",
      fitnessLevel: formData.fitnessLevel || "Beginner",
      medicalIssues: formData.medicalIssues || "",
      availableEquipment: formData.availableEquipment || "Bodyweight only",
      timeCommitment: formData.timeCommitment || "",
      goals: formData.goals || "",
      expertSuggestions: initialProfile?.expertSuggestions || "Analysis pending...",
      lastAnalysisDate: initialProfile?.lastAnalysisDate || new Date().toISOString(),
      currentProgram: initialProfile?.currentProgram // Preserve existing program if any
    };
    onSave(profile);
  };

  return (
    <div className="min-h-screen bg-slate-900 text-white p-4 md:p-8">
      <div className="max-w-2xl mx-auto">
        <header className="flex justify-between items-center mb-8 border-b border-slate-700 pb-4">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold text-blue-400">Coach Intake Form</h1>
            <p className="text-slate-400 mt-1">Let's build your perfect training program.</p>
          </div>
          <button onClick={onBack} className="text-slate-400 hover:text-white transition-colors">
            &larr; Back
          </button>
        </header>

        <form onSubmit={handleSubmit} className="space-y-6 bg-slate-800 p-6 md:p-8 rounded-2xl border border-slate-700 shadow-xl">
          
          {/* Section 1: The Basics */}
          <div className="space-y-4">
            <h2 className="text-xl font-semibold text-blue-300 border-b border-slate-700 pb-2">1. The Basics</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-300 mb-1">Display Name</label>
                <input
                  type="text"
                  name="displayName"
                  value={formData.displayName}
                  onChange={handleChange}
                  className="w-full px-4 py-2 bg-slate-900 border border-slate-600 rounded-lg focus:ring-2 focus:ring-blue-500 text-white"
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-sm font-medium text-slate-300 mb-1">Age</label>
                  <input
                    type="number"
                    name="age"
                    value={formData.age}
                    onChange={handleChange}
                    placeholder="e.g. 25"
                    className="w-full px-4 py-2 bg-slate-900 border border-slate-600 rounded-lg focus:ring-2 focus:ring-blue-500 text-white"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-300 mb-1">Weight (kg/lbs)</label>
                  <input
                    type="text"
                    name="weight"
                    value={formData.weight}
                    onChange={handleChange}
                    placeholder="e.g. 75kg"
                    className="w-full px-4 py-2 bg-slate-900 border border-slate-600 rounded-lg focus:ring-2 focus:ring-blue-500 text-white"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Section 2: Fitness Profile */}
          <div className="space-y-4 pt-4">
            <h2 className="text-xl font-semibold text-blue-300 border-b border-slate-700 pb-2">2. Fitness Profile</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-300 mb-1">Experience Level</label>
                <select
                  name="fitnessLevel"
                  value={formData.fitnessLevel}
                  onChange={handleChange}
                  className="w-full px-4 py-2 bg-slate-900 border border-slate-600 rounded-lg focus:ring-2 focus:ring-blue-500 text-white"
                >
                  <option value="Beginner">Beginner (New to lifting)</option>
                  <option value="Intermediate">Intermediate (1-3 years)</option>
                  <option value="Advanced">Advanced (3+ years)</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-300 mb-1">Available Equipment</label>
                <select
                  name="availableEquipment"
                  value={formData.availableEquipment}
                  onChange={handleChange}
                  className="w-full px-4 py-2 bg-slate-900 border border-slate-600 rounded-lg focus:ring-2 focus:ring-blue-500 text-white"
                >
                  <option value="Bodyweight only">Bodyweight Only (No gear)</option>
                  <option value="Dumbbells/Kettlebells">Dumbbells / Kettlebells</option>
                  <option value="Full Gym">Full Gym Access</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-300 mb-1">Time Commitment</label>
              <input
                type="text"
                name="timeCommitment"
                value={formData.timeCommitment}
                onChange={handleChange}
                placeholder="e.g. 3 days a week, 45 mins per session"
                className="w-full px-4 py-2 bg-slate-900 border border-slate-600 rounded-lg focus:ring-2 focus:ring-blue-500 text-white"
              />
            </div>
          </div>

          {/* Section 3: Goals & Health */}
          <div className="space-y-4 pt-4">
            <h2 className="text-xl font-semibold text-blue-300 border-b border-slate-700 pb-2">3. Goals & Health</h2>
            <div>
              <label className="block text-sm font-medium text-slate-300 mb-1">What is your main goal?</label>
              <textarea
                name="goals"
                value={formData.goals}
                onChange={handleChange}
                placeholder="e.g. I want to build muscle, lose 5kg, and get better at squats."
                className="w-full px-4 py-2 bg-slate-900 border border-slate-600 rounded-lg focus:ring-2 focus:ring-blue-500 text-white h-20"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-300 mb-1 flex items-center gap-2">
                <span>Medical Issues or Past Injuries</span>
                <span className="text-xs bg-amber-500/20 text-amber-300 px-2 py-0.5 rounded uppercase tracking-wider">Crucial</span>
              </label>
              <textarea
                name="medicalIssues"
                value={formData.medicalIssues}
                onChange={handleChange}
                placeholder="e.g. My left shoulder hurts when I press overhead, and I have a bad right knee."
                className="w-full px-4 py-2 bg-slate-900 border border-amber-500/50 rounded-lg focus:ring-2 focus:ring-amber-500 text-white h-20 placeholder-slate-500"
              />
              <p className="text-xs text-slate-400 mt-1">Your AI Coach will modify exercises to avoid aggravating these areas.</p>
            </div>
          </div>

          <div className="pt-6">
            <button
              type="submit"
              disabled={isAnalyzing}
              className="w-full bg-blue-600 hover:bg-blue-500 text-white font-bold py-4 rounded-xl transition-all shadow-lg hover:shadow-blue-500/20 disabled:opacity-50 flex items-center justify-center gap-3 text-lg"
            >
              {isAnalyzing ? (
                <>
                  <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  Generating Program...
                </>
              ) : (
                "Save & Generate Program"
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};