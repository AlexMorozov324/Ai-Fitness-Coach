import React, { useState } from "react";
import { UserProfile } from "../types";

const DAYS = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"] as const;
const DAY_SHORT: Record<string, string> = {
  Sunday:"Sun", Monday:"Mon", Tuesday:"Tue", Wednesday:"Wed",
  Thursday:"Thu", Friday:"Fri", Saturday:"Sat",
};
const GOALS = [
  { value: "Lose Fat",     subtitle: "Reduce body fat and improve definition" },
  { value: "Build Muscle", subtitle: "Increase strength and muscle mass" },
  { value: "Stay Fit",     subtitle: "Maintain general health and fitness" },
] as const;

const parseTrainingDays = (raw: string | undefined): string[] => {
  if (!raw) return [];
  return raw.split(",").map(d => d.trim()).filter(d => (DAYS as readonly string[]).includes(d));
};

const parseGoal = (raw: string | undefined): string => {
  if (!raw) return "";
  const match = GOALS.find(g => g.value === raw);
  return match ? match.value : "";
};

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
    goals: "",
    ...initialProfile
  });

  const [selectedDays, setSelectedDays] = useState<string[]>(() => parseTrainingDays(initialProfile?.trainingDays));
  const [selectedGoal, setSelectedGoal] = useState<string>(() => parseGoal(initialProfile?.goals));
  const [errors, setErrors] = useState<{ days?: string; goal?: string }>({});

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const toggleDay = (day: string) => {
    setSelectedDays(prev =>
      prev.includes(day) ? prev.filter(d => d !== day) : [...prev, day]
    );
    setErrors(prev => ({ ...prev, days: undefined }));
  };

  const handleGoalSelect = (goal: string) => {
    setSelectedGoal(goal);
    setErrors(prev => ({ ...prev, goal: undefined }));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const newErrors: { days?: string; goal?: string } = {};
    if (selectedDays.length === 0) newErrors.days = "Please select at least one training day.";
    if (!selectedGoal) newErrors.goal = "Please select a goal.";
    if (newErrors.days || newErrors.goal) {
      setErrors(newErrors);
      return;
    }
    const fd = formData as UserProfile;
    const profile: UserProfile = {
      userId: user,
      displayName: fd.displayName || user,
      age: fd.age || "",
      height: fd.height || "",
      weight: fd.weight || "",
      fitnessLevel: fd.fitnessLevel || "Beginner",
      medicalIssues: fd.medicalIssues || "",
      availableEquipment: fd.availableEquipment || "Bodyweight only",
      timeCommitment: `${selectedDays.length} day${selectedDays.length !== 1 ? "s" : ""} a week`,
      trainingDays: selectedDays.join(", "),
      goals: selectedGoal,
      lastAnalysisDate: initialProfile?.lastAnalysisDate || new Date().toISOString(),
      currentProgram: initialProfile?.currentProgram,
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
              <div className="grid grid-cols-3 gap-2">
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
                  <label className="block text-sm font-medium text-slate-300 mb-1">Height (cm)</label>
                  <input
                    type="text"
                    name="height"
                    value={(formData as UserProfile).height ?? ""}
                    onChange={handleChange}
                    placeholder="e.g. 178"
                    className="w-full px-4 py-2 bg-slate-900 border border-slate-600 rounded-lg focus:ring-2 focus:ring-blue-500 text-white"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-300 mb-1">Weight (kg)</label>
                  <input
                    type="text"
                    name="weight"
                    value={formData.weight}
                    onChange={handleChange}
                    placeholder="e.g. 75"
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
              <label className="block text-sm font-medium text-slate-300 mb-2 flex items-center gap-2">
                Training Days
                <span className="text-xs bg-blue-500/20 text-blue-300 px-2 py-0.5 rounded uppercase tracking-wider">For Reminders</span>
              </label>
              <div className="flex gap-2 flex-wrap">
                {DAYS.map((day) => (
                  <button
                    key={day}
                    type="button"
                    onClick={() => toggleDay(day)}
                    className={`px-3 py-2 rounded-lg border font-medium text-sm transition-all ${
                      selectedDays.includes(day)
                        ? "bg-blue-600 border-blue-500 text-white"
                        : "bg-slate-900 border-slate-600 text-slate-400 hover:border-slate-400"
                    }`}
                  >
                    {DAY_SHORT[day]}
                  </button>
                ))}
              </div>
              {selectedDays.length > 0 && (
                <p className="text-xs text-slate-400 mt-2">Selected: {selectedDays.join(", ")}</p>
              )}
              {errors.days && <p className="text-xs text-red-400 mt-1">{errors.days}</p>}
              <p className="text-xs text-slate-500 mt-1">The Telegram bot will remind you if you haven't trained by 7 PM on these days.</p>
            </div>
          </div>

          {/* Section 3: Goals & Health */}
          <div className="space-y-4 pt-4">
            <h2 className="text-xl font-semibold text-blue-300 border-b border-slate-700 pb-2">3. Goals & Health</h2>

            <div>
              <label className="block text-sm font-medium text-slate-300 mb-2">What is your main goal?</label>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {GOALS.map(({ value, subtitle }) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => handleGoalSelect(value)}
                    className={`p-4 rounded-xl border text-left transition-all ${
                      selectedGoal === value
                        ? "bg-blue-600/20 border-blue-500"
                        : "bg-slate-900 border-slate-600 hover:border-slate-400"
                    }`}
                  >
                    <div className="font-bold text-white text-sm">{value}</div>
                    <div className="text-xs text-slate-400 mt-1">{subtitle}</div>
                  </button>
                ))}
              </div>
              {errors.goal && <p className="text-xs text-red-400 mt-2">{errors.goal}</p>}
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

          {/* Section 4: Nutrition Targets (AI-calculated, read-only) */}
          <div className="space-y-3 pt-4">
            <h2 className="text-xl font-semibold text-blue-300 border-b border-slate-700 pb-2">4. Daily Nutrition Targets</h2>
            {initialProfile?.dailyCalories ? (
              <>
                <p className="text-xs text-slate-400">Automatically calculated by your AI coach based on your age, height, weight, goals, and current workout program. Updates whenever you save your profile.</p>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  {[
                    { label: "Calories", value: initialProfile.dailyCalories, unit: "kcal", color: "text-amber-300" },
                    { label: "Protein", value: initialProfile.dailyProteinG, unit: "g", color: "text-blue-300" },
                    { label: "Carbs", value: initialProfile.dailyCarbsG, unit: "g", color: "text-green-300" },
                    { label: "Fat", value: initialProfile.dailyFatG, unit: "g", color: "text-pink-300" },
                  ].map(({ label, value, unit, color }) => (
                    <div key={label} className="bg-slate-900 border border-slate-700 rounded-xl p-3 text-center">
                      <div className={`text-xl font-bold ${color}`}>{value ?? "—"}<span className="text-xs font-normal ml-0.5">{unit}</span></div>
                      <div className="text-xs text-slate-500 mt-0.5">{label}</div>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="bg-slate-900 border border-dashed border-slate-600 rounded-xl p-4 text-center">
                <p className="text-slate-400 text-sm">Your AI coach will calculate personalized nutrition targets after you save your profile with age, height, and weight.</p>
              </div>
            )}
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
