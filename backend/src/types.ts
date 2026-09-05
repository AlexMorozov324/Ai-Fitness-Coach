export interface ExerciseLog {
  name: string;
  durationSeconds: number;
  reps: number;
  feedback: string[];
  setNumber?: number;
  targetReps?: number;
}

export interface WorkoutSession {
  id: string;
  userId: string;
  date: string;
  totalDurationSeconds: number;
  exercises: ExerciseLog[];
  programName?: string;
}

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

export interface UserProfile {
  userId: string;
  displayName: string;
  age?: string;
  height?: string;
  weight?: string;
  fitnessLevel?: string;
  medicalIssues?: string;
  availableEquipment?: string;
  timeCommitment?: string;
  trainingDays?: string;
  goals: string;
  currentProgram?: WorkoutProgram;
  lastAnalysisDate: string;
}

/**
 * A profile row joined with its user row — every column the app reads.
 * `UserProfile` is the subset the frontend and the AI prompts care about;
 * these extras are stored per user but not part of the intake form.
 */
export interface FullProfile extends UserProfile {
  aiNotes?: string;
  dailyCalories?: number;
  dailyProteinG?: number;
  dailyCarbsG?: number;
  dailyFatG?: number;
  programStartDate?: string;
}
