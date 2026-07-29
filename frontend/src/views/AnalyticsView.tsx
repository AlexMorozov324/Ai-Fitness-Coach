import React, { useState, useEffect } from "react";
import { api } from "../lib/api";
import { getStoredUser } from "../lib/auth";
import { AnalyticsData, NutritionLog, NutritionDay, MealPlan } from "../types";
import {
  LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, BarChart, Bar, Legend,
} from "recharts";

interface Props {
  onBack: () => void;
}

const EXERCISE_COLORS: Record<string, string> = {
  Squat: "#60a5fa",
  PushUp: "#34d399",
  ShoulderPress: "#f472b6",
  Lunge: "#fb923c",
  BicepCurl: "#a78bfa",
  LateralRaise: "#facc15",
  TricepDip: "#2dd4bf",
};

export const AnalyticsView = ({ onBack }: Props) => {
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [weightInput, setWeightInput] = useState("");
  const [weightSaving, setWeightSaving] = useState(false);
  const [activeExercise, setActiveExercise] = useState<string | null>(null);
  const [expandedSession, setExpandedSession] = useState<string | null>(null);
  const [error, setError] = useState("");

  // Nutrition
  const [todayMeals, setTodayMeals] = useState<NutritionLog[]>([]);
  const [nutritionHistory, setNutritionHistory] = useState<NutritionDay[]>([]);
  const [mealInput, setMealInput] = useState("");
  const [mealLogging, setMealLogging] = useState(false);
  const mealPlanKey = `meal_plan_${getStoredUser()?.username ?? 'unknown'}`;
  const [mealPlan, setMealPlan] = useState<MealPlan | null>(() => {
    try {
      const saved = localStorage.getItem(mealPlanKey);
      return saved ? (JSON.parse(saved) as MealPlan) : null;
    } catch { return null; }
  });
  const [generatingPlan, setGeneratingPlan] = useState(false);

  useEffect(() => {
    api.getAnalytics().then((d) => {
      setData(d);
      const exercises = Object.keys(d.exerciseHistory);
      if (exercises.length > 0) setActiveExercise(exercises[0]);
    }).catch(() => setError("Could not load analytics."));
    api.getNutrition().then(setTodayMeals).catch(() => {});
    api.getNutritionHistory().then(setNutritionHistory).catch(() => {});
  }, []);

  const handleLogMeal = async () => {
    if (!mealInput.trim()) return;
    setMealLogging(true);
    try {
      await api.logMeal(mealInput.trim());
      const [meals, history] = await Promise.all([api.getNutrition(), api.getNutritionHistory()]);
      setTodayMeals(meals);
      setNutritionHistory(history);
      setMealInput("");
    } finally {
      setMealLogging(false);
    }
  };

  const handleGenerateMealPlan = async () => {
    setGeneratingPlan(true);
    try {
      const plan = await api.generateMealPlan();
      setMealPlan(plan);
      if (plan) localStorage.setItem(mealPlanKey, JSON.stringify(plan));
    } catch {
      setError("Could not generate meal plan. Make sure you have nutrition targets set in your profile.");
    } finally {
      setGeneratingPlan(false);
    }
  };

  const handleDeleteMeal = async (id: number) => {
    await api.deleteMeal(id);
    const [meals, history] = await Promise.all([api.getNutrition(), api.getNutritionHistory()]);
    setTodayMeals(meals);
    setNutritionHistory(history);
  };

  const todayTotals = todayMeals.reduce(
    (acc, m) => ({
      calories: acc.calories + (m.calories ?? 0),
      protein: acc.protein + (m.protein_g ?? 0),
      carbs: acc.carbs + (m.carbs_g ?? 0),
      fat: acc.fat + (m.fat_g ?? 0),
    }),
    { calories: 0, protein: 0, carbs: 0, fat: 0 },
  );

  const handleLogWeight = async () => {
    const kg = parseFloat(weightInput);
    if (isNaN(kg) || kg <= 0) return;
    setWeightSaving(true);
    try {
      await api.logWeight(kg);
      const fresh = await api.getAnalytics();
      setData(fresh);
      setWeightInput("");
    } finally {
      setWeightSaving(false);
    }
  };

  const formatDuration = (s: number) => `${Math.floor(s / 60)}m ${s % 60}s`;

  return (
    <div className="min-h-screen bg-slate-900 text-white">
      <header className="bg-slate-800 p-4 border-b border-slate-700 flex items-center justify-between shadow-md">
        <button onClick={onBack} className="text-slate-400 hover:text-white font-medium transition-colors">
          &larr; Back
        </button>
        <h1 className="font-bold text-lg text-blue-400">Progress & Analytics</h1>
        <div className="w-16" />
      </header>

      {error && <div className="p-4 text-red-400 text-center">{error}</div>}

      {!data ? (
        <div className="flex items-center justify-center h-64">
          <div className="w-8 h-8 border-4 border-blue-500/30 border-t-blue-500 rounded-full animate-spin" />
        </div>
      ) : (
        <div className="max-w-3xl mx-auto p-4 md:p-6 space-y-6">

          {/* --- Stats Row --- */}
          <div className="grid grid-cols-3 gap-3">
            {[
              { label: "Total Sessions", value: data.totalSessions, icon: "🏋️" },
              { label: "Current Streak", value: `${data.currentStreak}d`, icon: "🔥" },
              { label: "Best Streak", value: `${data.maxStreak}d`, icon: "🏆" },
            ].map((s) => (
              <div key={s.label} className="bg-slate-800 rounded-2xl p-4 text-center border border-slate-700">
                <div className="text-2xl mb-1">{s.icon}</div>
                <div className="text-2xl font-bold text-white">{s.value}</div>
                <div className="text-xs text-slate-400 mt-0.5">{s.label}</div>
              </div>
            ))}
          </div>

          {/* --- Personal Bests --- */}
          {Object.keys(data.personalBests).length > 0 && (
            <div className="bg-slate-800 rounded-2xl p-5 border border-slate-700">
              <h2 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-3">Personal Bests (single set)</h2>
              <div className="flex flex-wrap gap-3">
                {Object.entries(data.personalBests).map(([name, reps]) => (
                  <div key={name} className="bg-slate-900 rounded-xl px-4 py-2 border border-slate-700 flex items-center gap-2">
                    <span className="w-3 h-3 rounded-full" style={{ background: EXERCISE_COLORS[name] || "#94a3b8" }} />
                    <span className="text-slate-300">{name}</span>
                    <span className="font-bold text-white">{reps} reps</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* --- Exercise Progress Chart --- */}
          {Object.keys(data.exerciseHistory).length > 0 && (
            <div className="bg-slate-800 rounded-2xl p-5 border border-slate-700">
              <h2 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-3">Reps Over Time</h2>
              <div className="flex gap-2 flex-wrap mb-4">
                {Object.keys(data.exerciseHistory).map((name) => (
                  <button
                    key={name}
                    onClick={() => setActiveExercise(name)}
                    className={`px-3 py-1 rounded-full text-sm font-medium transition-all ${activeExercise === name ? "text-white" : "bg-slate-700 text-slate-400 hover:text-white"}`}
                    style={activeExercise === name ? { background: EXERCISE_COLORS[name] || "#60a5fa" } : {}}
                  >
                    {name}
                  </button>
                ))}
              </div>
              {activeExercise && data.exerciseHistory[activeExercise] && (
                <ResponsiveContainer width="100%" height={200}>
                  <LineChart data={data.exerciseHistory[activeExercise]}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
                    <XAxis dataKey="date" tick={{ fill: "#94a3b8", fontSize: 11 }} tickLine={false} />
                    <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} tickLine={false} axisLine={false} />
                    <Tooltip
                      contentStyle={{ background: "#1e293b", border: "1px solid #334155", borderRadius: 8 }}
                      labelStyle={{ color: "#94a3b8" }}
                      itemStyle={{ color: EXERCISE_COLORS[activeExercise] || "#60a5fa" }}
                    />
                    <Line
                      type="monotone"
                      dataKey="reps"
                      stroke={EXERCISE_COLORS[activeExercise] || "#60a5fa"}
                      strokeWidth={2}
                      dot={{ r: 4, fill: EXERCISE_COLORS[activeExercise] || "#60a5fa" }}
                      activeDot={{ r: 6 }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>
          )}

          {/* --- Body Weight --- */}
          <div className="bg-slate-800 rounded-2xl p-5 border border-slate-700">
            <h2 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-3">Body Weight</h2>
            <div className="flex gap-2 mb-4">
              <input
                type="number"
                value={weightInput}
                onChange={(e) => setWeightInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleLogWeight()}
                placeholder="kg (e.g. 75.5)"
                className="flex-1 bg-slate-900 border border-slate-600 rounded-xl px-4 py-2.5 text-white placeholder-slate-500 outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                onClick={handleLogWeight}
                disabled={weightSaving}
                className="bg-blue-600 hover:bg-blue-500 text-white font-bold px-5 rounded-xl transition-all disabled:opacity-50"
              >
                Log
              </button>
            </div>
            {data.weightLogs.length > 1 ? (
              <ResponsiveContainer width="100%" height={160}>
                <LineChart data={data.weightLogs}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
                  <XAxis dataKey="date" tick={{ fill: "#94a3b8", fontSize: 11 }} tickLine={false} />
                  <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} tickLine={false} axisLine={false} domain={["auto", "auto"]} />
                  <Tooltip
                    contentStyle={{ background: "#1e293b", border: "1px solid #334155", borderRadius: 8 }}
                    labelStyle={{ color: "#94a3b8" }}
                    itemStyle={{ color: "#f472b6" }}
                    formatter={(v) => [`${v} kg`, "Weight"]}
                  />
                  <Line type="monotone" dataKey="weight_kg" stroke="#f472b6" strokeWidth={2} dot={{ r: 4, fill: "#f472b6" }} activeDot={{ r: 6 }} />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <p className="text-slate-500 text-sm text-center py-4">Log at least 2 entries to see your trend.</p>
            )}
          </div>

          {/* --- Muscle Groups This Week --- */}
          {Object.keys(data.weeklyMuscleGroups).length > 0 && (
            <div className="bg-slate-800 rounded-2xl p-5 border border-slate-700">
              <h2 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-3">Muscles Trained This Week</h2>
              <div className="flex flex-wrap gap-2">
                {Object.entries(data.weeklyMuscleGroups)
                  .sort((a, b) => b[1] - a[1])
                  .map(([muscle, reps]) => {
                    const maxReps = Math.max(...Object.values(data.weeklyMuscleGroups));
                    const intensity = reps / maxReps;
                    return (
                      <div
                        key={muscle}
                        className="rounded-xl px-3 py-2 text-center border transition-all"
                        style={{
                          background: `rgba(96,165,250,${0.1 + intensity * 0.5})`,
                          borderColor: `rgba(96,165,250,${0.2 + intensity * 0.5})`,
                        }}
                      >
                        <div className="text-sm font-bold text-white">{muscle}</div>
                        <div className="text-xs text-slate-400">{reps} reps</div>
                      </div>
                    );
                  })}
              </div>
              {/* Warn about untrained groups */}
              {(() => {
                const allGroups = ['Quads', 'Glutes', 'Hamstrings', 'Chest', 'Shoulders', 'Triceps', 'Biceps'];
                const untrained = allGroups.filter((g) => !data.weeklyMuscleGroups[g]);
                return untrained.length > 0 ? (
                  <p className="text-xs text-amber-400/80 mt-3">
                    Not trained this week: {untrained.join(', ')} — consider adding these to your next session.
                  </p>
                ) : <p className="text-xs text-green-400/80 mt-3">All major muscle groups hit this week!</p>;
              })()}
            </div>
          )}

          {/* --- Nutrition Tracker --- */}
          <div className="bg-slate-800 rounded-2xl p-5 border border-slate-700">
            <h2 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-3">Today's Nutrition</h2>

            {/* Today's macro totals */}
            {todayMeals.length > 0 && (
              <div className="grid grid-cols-4 gap-2 mb-4">
                {[
                  { label: "Calories", value: Math.round(todayTotals.calories), unit: "kcal", color: "text-amber-300" },
                  { label: "Protein", value: Math.round(todayTotals.protein), unit: "g", color: "text-blue-300" },
                  { label: "Carbs", value: Math.round(todayTotals.carbs), unit: "g", color: "text-green-300" },
                  { label: "Fat", value: Math.round(todayTotals.fat), unit: "g", color: "text-pink-300" },
                ].map(({ label, value, unit, color }) => (
                  <div key={label} className="bg-slate-900 rounded-xl p-3 text-center border border-slate-700">
                    <div className={`text-lg font-bold ${color}`}>{value}<span className="text-xs font-normal ml-0.5">{unit}</span></div>
                    <div className="text-xs text-slate-500 mt-0.5">{label}</div>
                  </div>
                ))}
              </div>
            )}

            {/* Log meal input */}
            <div className="flex gap-2 mb-4">
              <input
                value={mealInput}
                onChange={(e) => setMealInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleLogMeal()}
                placeholder='Describe a meal (e.g. "2 eggs and toast with butter")'
                className="flex-1 bg-slate-900 border border-slate-600 rounded-xl px-4 py-2.5 text-white placeholder-slate-500 outline-none focus:ring-2 focus:ring-amber-500 text-sm"
              />
              <button
                onClick={handleLogMeal}
                disabled={mealLogging}
                className="bg-amber-600 hover:bg-amber-500 text-white font-bold px-4 rounded-xl transition-all disabled:opacity-50 text-sm"
              >
                {mealLogging ? "..." : "Log"}
              </button>
            </div>

            {/* Today's meal list */}
            {todayMeals.length > 0 ? (
              <div className="space-y-2 mb-4">
                {todayMeals.map((m) => (
                  <div key={m.id} className="flex items-start justify-between bg-slate-900 rounded-xl px-3 py-2 border border-slate-700">
                    <div>
                      <p className="text-sm text-slate-200">{m.meal_description}</p>
                      {m.calories != null && (
                        <p className="text-xs text-slate-500 mt-0.5">
                          {Math.round(m.calories)} kcal · {Math.round(m.protein_g ?? 0)}g P · {Math.round(m.carbs_g ?? 0)}g C · {Math.round(m.fat_g ?? 0)}g F
                        </p>
                      )}
                    </div>
                    <button onClick={() => handleDeleteMeal(m.id)} className="text-slate-600 hover:text-red-400 ml-2 text-xs transition-colors flex-shrink-0">✕</button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-slate-500 text-sm mb-4">No meals logged today. Describe a meal above — AI will estimate the macros.</p>
            )}

            {/* 30-day macro history chart */}
            {nutritionHistory.length > 1 && (
              <>
                <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">30-Day Protein Trend</h3>
                <ResponsiveContainer width="100%" height={140}>
                  <BarChart data={nutritionHistory} margin={{ top: 0, right: 0, left: -20, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
                    <XAxis dataKey="date" tick={{ fill: "#94a3b8", fontSize: 9 }} tickLine={false} interval="preserveStartEnd" />
                    <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} tickLine={false} axisLine={false} />
                    <Tooltip
                      contentStyle={{ background: "#1e293b", border: "1px solid #334155", borderRadius: 8 }}
                      labelStyle={{ color: "#94a3b8" }}
                    />
                    <Bar dataKey="protein_g" name="Protein (g)" fill="#60a5fa" radius={[3, 3, 0, 0]} />
                    <Bar dataKey="carbs_g" name="Carbs (g)" fill="#34d399" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </>
            )}
          </div>

          {/* --- AI Meal Plan Generator --- */}
          <div className="bg-slate-800 rounded-2xl p-5 border border-slate-700">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-xs font-bold text-slate-400 uppercase tracking-wider">AI Meal Plan</h2>
              <button
                onClick={handleGenerateMealPlan}
                disabled={generatingPlan}
                className="text-sm bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-bold px-4 py-2 rounded-xl transition-all"
              >
                {generatingPlan ? "Generating..." : "Generate Today's Plan"}
              </button>
            </div>
            <p className="text-xs text-slate-500 mb-4">AI builds a full day of meals hitting your macro targets, personalised to your food preferences.</p>

            {mealPlan && (
              <>
                <div className="space-y-3 mb-4">
                  {mealPlan.meals.map((m, i) => (
                    <div key={i} className="bg-slate-900 rounded-xl p-3 border border-slate-700">
                      <div className="flex justify-between items-center mb-1">
                        <span className="text-xs font-bold text-amber-300 uppercase tracking-wider">{m.label}</span>
                        <span className="text-xs text-slate-400">{m.calories} kcal</span>
                      </div>
                      <p className="text-sm text-slate-200">{m.description}</p>
                      <p className="text-xs text-slate-500 mt-1">
                        {m.proteinG}g protein · {m.carbsG}g carbs · {m.fatG}g fat
                      </p>
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-4 gap-2 border-t border-slate-700 pt-3">
                  {[
                    { label: "Total", value: mealPlan.totalCalories, unit: "kcal", color: "text-amber-300" },
                    { label: "Protein", value: mealPlan.totalProteinG, unit: "g", color: "text-blue-300" },
                    { label: "Carbs", value: mealPlan.totalCarbsG, unit: "g", color: "text-green-300" },
                    { label: "Fat", value: mealPlan.totalFatG, unit: "g", color: "text-pink-300" },
                  ].map(({ label, value, unit, color }) => (
                    <div key={label} className="text-center">
                      <div className={`font-bold ${color}`}>{value}<span className="text-xs ml-0.5">{unit}</span></div>
                      <div className="text-xs text-slate-500">{label}</div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>

          {/* --- Session History --- */}
          {data.recentSessions.length > 0 && (
            <div className="bg-slate-800 rounded-2xl p-5 border border-slate-700">
              <h2 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-3">Recent Sessions</h2>
              <div className="space-y-2">
                {data.recentSessions.map((s) => (
                  <div key={s.id} className="border border-slate-700 rounded-xl overflow-hidden">
                    <button
                      onClick={() => setExpandedSession(expandedSession === s.id ? null : s.id)}
                      className="w-full flex justify-between items-center px-4 py-3 hover:bg-slate-700/50 transition-colors text-left"
                    >
                      <div>
                        <span className="font-medium text-white">{s.programName || "Free Practice"}</span>
                        <span className="text-slate-400 text-sm ml-2">{new Date(s.date).toLocaleDateString()}</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-slate-400 text-sm">{formatDuration(s.totalDurationSeconds)}</span>
                        <span className="text-slate-500 text-xs">{expandedSession === s.id ? "▲" : "▼"}</span>
                      </div>
                    </button>
                    {expandedSession === s.id && s.exercises.length > 0 && (
                      <div className="px-4 pb-3 space-y-1 border-t border-slate-700 pt-2">
                        {s.exercises.map((e, i) => (
                          <div key={i} className="flex justify-between text-sm">
                            <span className="text-slate-300">{e.name}{e.setNumber ? ` Set ${e.setNumber}` : ""}</span>
                            <span className="text-blue-400 font-medium">{e.reps}{e.targetReps ? `/${e.targetReps}` : ""} reps</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {data.totalSessions === 0 && (
            <div className="text-center py-12 text-slate-500">
              <div className="text-4xl mb-3">📊</div>
              <p>Complete your first session to see analytics!</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
