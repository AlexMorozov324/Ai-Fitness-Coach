import React, { useState, useEffect } from "react";
import { ViewState, WorkoutSession, UserProfile, WorkoutProgram, SessionSaveResult } from "./types";
import { api, setAuthErrorHandler } from "./lib/api";
import { getToken, setToken, clearToken, getStoredUser, setStoredUser } from "./lib/auth";
import { AuthView } from "./views/AuthView";
import { DashboardView } from "./views/DashboardView";
import { LiveSessionView } from "./views/LiveSessionView";
import { ProfileView } from "./views/ProfileView";
import { ChatView } from "./views/ChatView";
import { AnalyticsView } from "./views/AnalyticsView";
import { ProgramBuilderView } from "./views/ProgramBuilderView";
import { ProgramsLibraryView } from "./views/ProgramsLibraryView";

const App = () => {
  const [currentUser, setCurrentUser] = useState<string | null>(
    () => getStoredUser()?.username || null
  );
  const [view, setView] = useState<ViewState>(() => (getToken() ? "dashboard" : "auth"));
  const [currentProfile, setCurrentProfile] = useState<UserProfile | undefined>();
  const [sessions, setSessions] = useState<WorkoutSession[]>([]);
  const [isAnalyzing, setIsAnalyzing] = useState(false);

  // Redirect to auth on 401 from any API call
  useEffect(() => {
    setAuthErrorHandler(() => {
      setCurrentUser(null);
      setCurrentProfile(undefined);
      setSessions([]);
      setView("auth");
    });
  }, []);

  // Load profile + sessions when logged in or returning to dashboard
  useEffect(() => {
    if (!currentUser) return;
    api.getProfile().then(setCurrentProfile).catch(() => {});
    api.getSessions().then(setSessions).catch(() => {});
  }, [currentUser, view]);

  const handleLogin = async (username: string, password: string) => {
    const { token, user } = await api.login(username, password);
    setToken(token);
    setStoredUser(user);
    setCurrentUser(user.username);
    setView("dashboard");
  };

  const handleRegister = async (username: string, password: string, displayName: string) => {
    const { token, user } = await api.register(username, password, displayName);
    setToken(token);
    setStoredUser(user);
    setCurrentUser(user.username);
    setView("profile"); // Send new users straight to the intake form
  };

  const handleLogout = () => {
    clearToken();
    setCurrentUser(null);
    setCurrentProfile(undefined);
    setSessions([]);
    setView("auth");
  };

  const handleEndSession = async (sessionData: WorkoutSession): Promise<SessionSaveResult> => {
    const result = await api.saveSession(sessionData);
    setSessions((prev) => [sessionData, ...prev]);
    return result;
  };

  const handleSaveProfile = async (profile: UserProfile) => {
    setIsAnalyzing(true);
    try {
      const newProgram = await api.generateProgram(profile, sessions);
      const finalProfile: UserProfile = {
        ...profile,
        currentProgram: newProgram || profile.currentProgram,
        lastAnalysisDate: newProgram
          ? new Date().toISOString()
          : (profile.lastAnalysisDate ?? new Date().toISOString()),
      };
      await api.saveProfile(finalProfile);
      setCurrentProfile(finalProfile);
    } finally {
      setIsAnalyzing(false);
      setView("dashboard");
    }
  };

  if (view === "auth") return <AuthView onLogin={handleLogin} onRegister={handleRegister} />;

  if (view === "live")
    return (
      <LiveSessionView
        userId={currentUser!}
        onEndSession={handleEndSession}
        onGoToDashboard={() => setView("dashboard")}
      />
    );

  if (view === "profile")
    return (
      <ProfileView
        user={currentUser!}
        initialProfile={currentProfile}
        onSave={handleSaveProfile}
        onBack={() => setView("dashboard")}
        isAnalyzing={isAnalyzing}
      />
    );

  const handleProgramSaved = (program: WorkoutProgram) => {
    setCurrentProfile((prev) =>
      prev ? { ...prev, currentProgram: program, lastAnalysisDate: new Date().toISOString() } : prev
    );
  };

  if (view === "chat")
    return (
      <ChatView
        userProfile={currentProfile}
        sessions={sessions}
        onBack={() => setView("dashboard")}
        onProgramSaved={handleProgramSaved}
      />
    );

  if (view === "analytics")
    return <AnalyticsView onBack={() => setView("dashboard")} />;

  if (view === "builder")
    return (
      <ProgramBuilderView
        profile={currentProfile}
        onSaved={(program) => { handleProgramSaved(program); setView("dashboard"); }}
        onBack={() => setView("dashboard")}
      />
    );

  if (view === "programs")
    return (
      <ProgramsLibraryView
        onBack={() => setView("dashboard")}
        onActivated={(program) => { handleProgramSaved(program); setView("dashboard"); }}
        onBuildNew={() => setView("builder")}
      />
    );

  return (
    <DashboardView
      user={currentUser!}
      sessions={sessions}
      profile={currentProfile}
      onStartSession={() => setView("live")}
      onLogout={handleLogout}
      onNavigateToProfile={() => setView("profile")}
      onNavigateToChat={() => setView("chat")}
      onNavigateToAnalytics={() => setView("analytics")}
      onNavigateToProgramBuilder={() => setView("builder")}
      onNavigateToPrograms={() => setView("programs")}
    />
  );
};

export default App;
