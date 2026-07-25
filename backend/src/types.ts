export interface ExerciseLog {
  name: string;
  durationSeconds: number;
  reps: number;
  feedback: string[];
  setNumber?: number;
  targetReps?: number;
  rpe?: number; // Rate of Perceived Exertion 1–5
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
