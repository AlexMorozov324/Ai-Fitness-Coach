export interface ExerciseLog {
  name: string;
  durationSeconds: number;
  reps: number;
  feedback: string[];
  setNumber?: number;   // which set this log represents (1-indexed)
  targetReps?: number;  // target reps for this set from the program
  rpe?: number;         // Rate of Perceived Exertion 1–5
}

export interface WorkoutSession {
  id: string;
  userId: string;
  date: string; // ISO String
  totalDurationSeconds: number;
  exercises: ExerciseLog[];
  programName?: string; // name of the program followed, if any
}

// --- Training Program Types ---
export interface ProgramExercise {
  name: string;
  sets: number;
  reps: number;
  restSeconds: number;
  coachNotes: string;
}

export interface WorkoutProgram {
  workoutName: string;
  warmup: string[];
  exercises: ProgramExercise[];
  cooldown?: string[]; // optional override; auto-generated from muscle groups if absent
}

// --- User Profile ---
export interface UserProfile {
  userId: string;
  displayName: string;

  // Intake Form Data
  age?: string;
  height?: string;
  weight?: string;
  fitnessLevel?: string;   // Beginner | Intermediate | Advanced
  medicalIssues?: string;  // e.g., Left shoulder pain, bad knees
  availableEquipment?: string; // e.g., Bodyweight only, Dumbbells
  timeCommitment?: string; // e.g., 3 days a week, 45 mins
  trainingDays?: string;   // e.g., Monday, Wednesday, Friday

  goals: string;

  // The Active Program
  currentProgram?: WorkoutProgram;

  lastAnalysisDate: string;

  // Telegram integration
  telegramLinked?: boolean;
  telegramBotUsername?: string;

  // Extended fields (from backend)
  aiNotes?: string;
  programStartDate?: string;
  dailyCalories?: number;
  dailyProteinG?: number;
  dailyCarbsG?: number;
  dailyFatG?: number;
}

// --- Programs Library ---
export interface SavedProgram {
  id: number;
  name: string;
  program: WorkoutProgram;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

// --- Nutrition ---
export interface NutritionLog {
  id: number;
  date: string;
  meal_description: string;
  calories: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  created_at: string;
}

export interface NutritionDay {
  date: string;
  calories: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
}

export interface DailyCheckin {
  sleepQuality: number;   // 1–5
  energyLevel: number;    // 1–5
  soreness: number;       // 1–5
  notes?: string;
}

export interface SessionSaveResult {
  id: string;
  adjustments: string[];  // human-readable descriptions of rep changes
  debrief: string;        // AI post-session text
}

export interface WeightLog {
  date: string;
  weight_kg: number;
}

export interface AnalyticsData {
  totalSessions: number;
  currentStreak: number;
  maxStreak: number;
  personalBests: Record<string, number>;
  exerciseHistory: Record<string, Array<{ date: string; reps: number }>>;
  weightLogs: WeightLog[];
  recentSessions: WorkoutSession[];
  weeklyMuscleGroups: Record<string, number>; // muscle group → total reps this week
}

export interface MealPlan {
  meals: Array<{ label: string; description: string; calories: number; proteinG: number; carbsG: number; fatG: number }>;
  totalCalories: number;
  totalProteinG: number;
  totalCarbsG: number;
  totalFatG: number;
}

export type ViewState = "auth" | "dashboard" | "live" | "profile" | "chat" | "analytics" | "builder" | "programs";
