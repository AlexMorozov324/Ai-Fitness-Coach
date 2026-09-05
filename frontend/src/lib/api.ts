import { getToken, clearToken, StoredUser } from './auth';
import type { UserProfile, WorkoutSession, WorkoutProgram, DailyCheckin, SessionSaveResult, AnalyticsData, SavedProgram, NutritionLog, NutritionDay, MealPlan } from '../types';

const BASE = '/api';

type AuthErrorHandler = () => void;
let onAuthError: AuthErrorHandler | null = null;

export function setAuthErrorHandler(fn: AuthErrorHandler): void {
  onAuthError = fn;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const token = getToken();
  const res = await fetch(BASE + path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options?.headers ?? {}),
    },
  });

  if (res.status === 401) {
    clearToken();
    onAuthError?.();
    throw new Error('Session expired. Please log in again.');
  }

  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `Request failed: ${res.status}`);
  }

  return res.json() as Promise<T>;
}

export const api = {
  login: (username: string, password: string) =>
    request<{ token: string; user: StoredUser }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  register: (username: string, password: string, displayName: string) =>
    request<{ token: string; user: StoredUser }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, password, displayName }),
    }),

  getProfile: () => request<UserProfile>('/profile'),

  saveProfile: (profile: UserProfile) =>
    request<{ success: boolean }>('/profile', {
      method: 'PUT',
      body: JSON.stringify(profile),
    }),

  getSessions: () => request<WorkoutSession[]>('/sessions'),

  saveSession: (session: WorkoutSession) =>
    request<SessionSaveResult>('/sessions', {
      method: 'POST',
      body: JSON.stringify(session),
    }),

  generateProgram: (profile: UserProfile, recentSessions: WorkoutSession[]) =>
    request<WorkoutProgram>('/ai/generate-program', {
      method: 'POST',
      body: JSON.stringify({ profile, recentSessions: recentSessions.slice(0, 5) }),
    }),

  // `turnId` names this turn so it can be cancelled; `signal` aborts the fetch
  // locally. Both are needed — see cancelChat.
  chat: (
    message: string,
    history: Array<{ role: string; text: string }>,
    profile?: UserProfile,
    sessions?: WorkoutSession[],
    turnId?: string,
    signal?: AbortSignal,
  ) =>
    request<{ reply: string; savedProgram?: WorkoutProgram | null }>('/ai/chat', {
      method: 'POST',
      body: JSON.stringify({ message, history, profile, sessions, turnId }),
      signal,
    }),

  /**
   * Tells the server to stop generating a turn. Aborting the fetch alone is not
   * enough: a proxy in between can keep the upstream request open, leaving the
   * agent running and the turn saved. `keepalive` so this survives the abort of
   * the request it is cancelling.
   */
  cancelChat: (turnId: string) =>
    request<{ cancelled: boolean }>('/ai/chat/cancel', {
      method: 'POST',
      body: JSON.stringify({ turnId }),
      keepalive: true,
    }),

  getChatHistory: () =>
    request<Array<{ role: string; text: string }>>('/chat/history'),

  clearChatHistory: () =>
    request<{ deleted: number }>('/chat/history', { method: 'DELETE' }),

  saveCheckin: (checkin: DailyCheckin) =>
    request<{ success: boolean }>('/checkins', {
      method: 'POST',
      body: JSON.stringify(checkin),
    }),

  getTodayCheckin: () =>
    request<DailyCheckin | null>('/checkins/today'),

  getAnalytics: () =>
    request<AnalyticsData>('/analytics'),

  logWeight: (weightKg: number, date?: string) =>
    request<{ success: boolean }>('/weight', {
      method: 'POST',
      body: JSON.stringify({ weightKg, date }),
    }),

  getWeightLogs: () =>
    request<Array<{ date: string; weight_kg: number }>>('/weight'),

  // Programs library
  getPrograms: () => request<SavedProgram[]>('/programs'),

  saveProgram: (name: string, program: WorkoutProgram) =>
    request<{ id: number }>('/programs', {
      method: 'POST',
      body: JSON.stringify({ name, program }),
    }),

  activateProgram: (id: number) =>
    request<{ success: boolean; program: WorkoutProgram }>(`/programs/${id}/activate`, {
      method: 'POST',
    }),

  deleteProgram: (id: number) =>
    request<{ success: boolean }>(`/programs/${id}`, { method: 'DELETE' }),

  // Nutrition
  getNutrition: (date?: string) =>
    request<NutritionLog[]>(`/nutrition${date ? `?date=${date}` : ''}`),

  getNutritionHistory: () => request<NutritionDay[]>('/nutrition/history'),

  logMeal: (mealDescription: string, date?: string) =>
    request<{ id: number; calories: number | null; protein_g: number | null; carbs_g: number | null; fat_g: number | null }>('/nutrition', {
      method: 'POST',
      body: JSON.stringify({ mealDescription, date }),
    }),

  deleteMeal: (id: number) =>
    request<{ success: boolean }>(`/nutrition/${id}`, { method: 'DELETE' }),

  generateMealPlan: () =>
    request<MealPlan>('/nutrition/meal-plan', { method: 'POST' }),
};
