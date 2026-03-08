import React, { useState, useEffect } from "react";
import { ViewState, WorkoutSession, UserProfile, WorkoutProgram } from "./types";
import { db } from "./lib/db";
import { AuthView } from "./views/AuthView";
import { DashboardView } from "./views/DashboardView";
import { LiveSessionView } from "./views/LiveSessionView";
import { ProfileView } from "./views/ProfileView";
import { ChatView } from "./views/ChatView";
import { GoogleGenAI } from "@google/genai";

const App = () => {
  const [currentUser, setCurrentUser] = useState<string | null>(null);
  const [view, setView] = useState<ViewState>("auth");
  const [currentProfile, setCurrentProfile] = useState<UserProfile | undefined>();
  const [sessions, setSessions] = useState<WorkoutSession[]>([]);
  const [isAnalyzing, setIsAnalyzing] = useState(false);

  // Load Data Effect
  useEffect(() => {
    if (currentUser) {
      db.getProfile(currentUser).then(setCurrentProfile);
      db.getSessions(currentUser).then(setSessions);
    }
  }, [currentUser, view]);

  // AI Logic for Program Generation
  const generateWorkoutProgram = async (profile: UserProfile, history: WorkoutSession[]): Promise<WorkoutProgram | null> => {
    try {
      // Fallback for API key depending on how your Vite env is configured
      const apiKey = process.env.API_KEY || localStorage.getItem("API_KEY") || "";
      if (!apiKey) throw new Error("API key missing. Check your .env file or localStorage.");

      const ai = new GoogleGenAI({ apiKey });

      const promptResponse = await fetch("/expert_prompt.txt");
      const systemInstruction = await promptResponse.text();

      // We feed the entire intake form to the AI coach
      const context = `
        USER INTAKE PROFILE:
        Age: ${profile.age || "Not specified"}
        Weight: ${profile.weight || "Not specified"}
        Fitness Level: ${profile.fitnessLevel || "Beginner"}
        Available Equipment: ${profile.availableEquipment || "None"}
        Time Commitment: ${profile.timeCommitment || "Not specified"}
        Goals: ${profile.goals || "Not specified"}
        Medical Issues: ${profile.medicalIssues || "None"}

        WORKOUT HISTORY:
        Total Past Sessions: ${history.length}
      `.trim();

      const response = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: [{ role: "user", parts: [{ text: context }] }],
        config: {
          systemInstruction,
          responseMimeType: "application/json", // Forces Gemini to output strict JSON
        },
      });

      let text = response.text || "{}";
      // Safety cleanup just in case the model wraps the JSON in markdown blocks
      text = text.replace(/```json/gi, "").replace(/```/g, "").trim();

      const programData = JSON.parse(text) as WorkoutProgram;
      return programData;
    } catch (error) {
      console.error("Failed to generate program:", error);
      return null;
    }
  };

  const handleLogin = (name: string) => {
    setCurrentUser(name);
    setView("dashboard");
  };

  const handleLogout = () => {
    setCurrentUser(null);
    setView("auth");
  };

  const handleStartSession = () => {
    setView("live");
  };

  const handleEndSession = async (sessionData: WorkoutSession) => {
    await db.saveSession(sessionData);
    setSessions((prev) => [sessionData, ...prev]);
    setView("dashboard");
  };

  const handleSaveProfile = async (profile: UserProfile) => {
    setIsAnalyzing(true);
    
    // Generate the new JSON workout program based on the intake form
    const newProgram = await generateWorkoutProgram(profile, sessions);

    const finalProfile = {
      ...profile,
      currentProgram: newProgram || profile.currentProgram,
    };

    await db.saveProfile(finalProfile);
    setCurrentProfile(finalProfile);
    setIsAnalyzing(false);
    setView("dashboard");
  };

  // Views
  if (view === "auth") return <AuthView onLogin={handleLogin} />;

  if (view === "live") return (
    <LiveSessionView
      userId={currentUser!}
      onEndSession={handleEndSession}
    />
  );

  if (view === "profile") return (
    <ProfileView
      user={currentUser!}
      initialProfile={currentProfile}
      onSave={handleSaveProfile}
      onBack={() => setView("dashboard")}
      isAnalyzing={isAnalyzing}
    />
  );

  if (view === "chat") return (
    <ChatView
      userProfile={currentProfile}
      sessions={sessions}
      onBack={() => setView("dashboard")}
    />
  );

  return (
    <DashboardView
      user={currentUser!}
      sessions={sessions}
      profile={currentProfile}
      onStartSession={handleStartSession}
      onLogout={handleLogout}
      onNavigateToProfile={() => setView("profile")}
      onNavigateToChat={() => setView("chat")}
    />
  );
};

export default App;