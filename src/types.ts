export interface ExerciseLog {
  name: string;
  durationSeconds: number;
  reps: number;
  feedback: string[];
}

export interface WorkoutSession {
  id: string;
  userId: string;
  date: string; // ISO String
  totalDurationSeconds: number;
  exercises: ExerciseLog[];
}

// --- NEW: Training Program Types ---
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
}

// --- UPDATED: User Profile ---
export interface UserProfile {
  userId: string;
  displayName: string;
  
  // --- New Intake Form Data ---
  age?: string;
  weight?: string;
  fitnessLevel?: string; // e.g., Beginner, Intermediate, Advanced
  medicalIssues?: string; // e.g., Left shoulder pain, bad knees
  availableEquipment?: string; // e.g., Bodyweight only, Dumbbells
  timeCommitment?: string; // e.g., 3 days a week, 45 mins
  
  // --- Existing Data ---
  birthday?: string;
  interests?: string;
  goals: string; 
  expertSuggestions: string; 
  
  // --- The Active Program ---
  currentProgram?: WorkoutProgram; 
  
  lastAnalysisDate: string;
}

export type ViewState = "auth" | "dashboard" | "live" | "profile" | "chat";

// ---- Live exercise types (non-breaking additions) ----
export type ExerciseName = "Squat" | "PushUp" | "ShoulderPress" | "Idle";
export type ExercisePhase = "up" | "down";

export type ExerciseAnalysis = {
  exercise: ExerciseName;
  reps: number;
  phase: ExercisePhase;
  detectedError: string;
  feedback: string;
  isGoodForm: boolean;
};