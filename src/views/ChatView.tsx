import React, { useState, useRef, useEffect, useMemo } from "react";
import { GoogleGenAI } from "@google/genai";
import { UserProfile, WorkoutSession } from "../types";
import ReactMarkdown from "react-markdown";

interface ChatViewProps {
  userProfile: UserProfile | undefined;
  sessions: WorkoutSession[];
  onBack: () => void;
}

interface Message {
  role: "user" | "model";
  text: string;
}

function getApiKey(): string | null {
  try {
    // 1. Check your .env file (Vite string replacement)
    const envKey = process.env.API_KEY;
    if (typeof envKey === "string" && envKey.trim()) return envKey.trim();

    // 2. Check the window object
    const fromWindow = (window as any)?.API_KEY;
    if (typeof fromWindow === "string" && fromWindow.trim()) return fromWindow.trim();

    // 3. Check local storage fallback
    const fromStorage = localStorage.getItem("API_KEY");
    if (typeof fromStorage === "string" && fromStorage.trim()) return fromStorage.trim();
  } catch {
    // ignore
  }
  return null;
}

function linkifyPlainUrls(text: string) {
  const tokens = text.split(/(\s+)/);
  return tokens
    .map((tok) => {
      const t = tok.trim();
      if (!t) return tok;
      const isUrl = /^https?:\/\/\S+$/i.test(t);
      if (!isUrl) return tok;
      if (tok.includes("](") || tok.includes(")")) return tok;
      return `[${t}](${t})`;
    })
    .join("");
}

export const ChatView = ({ userProfile, sessions, onBack }: ChatViewProps) => {
  const [messages, setMessages] = useState<Message[]>([
    {
      role: "model",
      text: `Hi ${userProfile?.displayName || "Athlete"}! I'm your AI Coach. How are you feeling after your last workout? Any aches or pains I should know about?`,
    },
  ]);

  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [lastError, setLastError] = useState<string>("");

  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scrollRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isLoading]);

  const apiKey = useMemo(() => getApiKey(), []);
  const canSend = !!apiKey && !isLoading;

  const buildHistoryContext = () => {
    const MAX_SESSIONS = 5; // Keep context tight for the chat model
    const slice = sessions.slice(0, MAX_SESSIONS);

    return slice
      .map((s, i) => {
        const date = new Date(s.date).toLocaleDateString();
        const exercisesList =
          s.exercises?.length
            ? s.exercises
                .map((e) => `- ${e.name}: ${e.reps} reps`)
                .join("\n")
            : "- (No exercises recorded)";

        return `#${i + 1} Session on ${date}\n${exercisesList}`;
      })
      .join("\n\n");
  };

  const handleSend = async () => {
    if (!input.trim() || isLoading) return;
    setLastError("");

    if (!apiKey) {
      setLastError(
        'Missing API key. Set it in DevTools Console: localStorage.setItem("API_KEY","YOUR_KEY") then refresh.'
      );
      return;
    }

    const userMsg = input.trim();
    setMessages((prev) => [...prev, { role: "user", text: userMsg }]);
    setInput("");
    setIsLoading(true);

    try {
      const ai = new GoogleGenAI({ apiKey });
      const promptResponse = await fetch("/chat_prompt.txt");
      const systemInstruction = await promptResponse.text();
      const historyContext = buildHistoryContext();

      // Injecting the new Intake Form and JSON Program data
      const context = `
CURRENT USER PROFILE:
Name: ${userProfile?.displayName || "Unknown"}
Age: ${userProfile?.age || "Not specified"}
Weight: ${userProfile?.weight || "Not specified"}
Fitness Level: ${userProfile?.fitnessLevel || "Beginner"}
Medical Issues & Injuries: ${userProfile?.medicalIssues || "None reported"}
Available Equipment: ${userProfile?.availableEquipment || "None"}
Goals: ${userProfile?.goals || "Not specified"}

CURRENT ACTIVE WORKOUT PROGRAM:
${userProfile?.currentProgram ? JSON.stringify(userProfile.currentProgram, null, 2) : "No active program set."}

WORKOUT HISTORY (most recent first):
Total Past Sessions: ${sessions.length}
${historyContext || "(No sessions yet)"}

INSTRUCTION:
- Read their profile and workout history carefully.
- If they ask about their "last workout", refer to Session #1.
- Tailor all advice to their specific Medical Issues. Do not suggest exercises that will hurt them.
      `.trim();

      const MAX_CHAT_TURNS = 12;
      const recent = messages.slice(-MAX_CHAT_TURNS);

      const response = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: [
          { role: "user", parts: [{ text: context }] },
          ...recent.map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
          { role: "user", parts: [{ text: userMsg }] },
        ],
        config: {
          systemInstruction,
          tools: [{ googleSearch: {} }],
        },
      });

      let responseText = response.text || "I didn’t get a response. Try again.";

      const groundingChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks;
      if (groundingChunks?.length) {
        const links = groundingChunks
          .map((c: any) => c?.web?.uri)
          .filter((uri: any) => typeof uri === "string" && (uri.includes("youtube.com") || uri.includes("youtu.be")))
          .slice(0, 3)
          .map((uri: string) => `- [Watch Demonstration](${uri})`)
          .join("\n");

        if (links) {
          responseText += `\n\n**Suggested Videos:**\n${links}`;
        }
      }

      setMessages((prev) => [...prev, { role: "model", text: responseText }]);
    } catch (error: any) {
      console.error(error);
      setLastError(error?.message || "Unknown error while calling Gemini.");
      setMessages((prev) => [
        ...prev,
        {
          role: "model",
          text: "Sorry — I couldn’t reach the AI right now. Make sure your API key is set.",
        },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="flex flex-col h-screen bg-slate-900 text-white">
      <header className="bg-slate-800 p-4 border-b border-slate-700 flex items-center justify-between shadow-md">
        <button onClick={onBack} className="text-slate-400 hover:text-white font-medium transition-colors">
          &larr; Back to Dashboard
        </button>
        <h1 className="font-bold text-lg text-blue-400">Coach AI</h1>
        <div className="w-8"></div>
      </header>

      {lastError && (
        <div className="bg-red-900/40 border-b border-red-500/40 text-red-100 p-3 text-sm flex justify-center">
          <span className="font-bold mr-2">Error:</span> <span className="opacity-90">{lastError}</span>
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-4 md:p-6 space-y-6">
        {messages.map((msg, idx) => (
          <div key={idx} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
            <div
              className={`max-w-[85%] md:max-w-[70%] rounded-2xl p-5 shadow-lg ${
                msg.role === "user"
                  ? "bg-blue-600 text-white"
                  : "bg-slate-800 text-slate-200 border border-slate-700"
              }`}
            >
              {msg.role === "user" ? (
                <div className="whitespace-pre-wrap text-lg leading-relaxed">{msg.text}</div>
              ) : (
                <div className="markdown-content">
                  <ReactMarkdown
                    components={{
                      a: ({ node, ...props }) => (
                        <a {...props} className="text-blue-400 hover:text-blue-300 underline font-semibold" target="_blank" rel="noopener noreferrer" />
                      ),
                      p: ({ node, ...props }) => <p {...props} className="mb-3 text-lg leading-relaxed last:mb-0" />,
                      ul: ({ node, ...props }) => <ul {...props} className="list-disc pl-5 mb-3 space-y-1" />,
                      strong: ({ node, ...props }) => <strong {...props} className="font-bold text-white" />,
                    }}
                  >
                    {linkifyPlainUrls(msg.text)}
                  </ReactMarkdown>
                </div>
              )}
            </div>
          </div>
        ))}

        {isLoading && (
          <div className="flex justify-start">
            <div className="bg-slate-800 rounded-2xl p-5 border border-slate-700 flex items-center space-x-2 shadow-lg">
              <div className="w-2.5 h-2.5 bg-blue-400 rounded-full animate-bounce"></div>
              <div className="w-2.5 h-2.5 bg-blue-400 rounded-full animate-bounce delay-75"></div>
              <div className="w-2.5 h-2.5 bg-blue-400 rounded-full animate-bounce delay-150"></div>
            </div>
          </div>
        )}
        <div ref={scrollRef} />
      </div>

      <div className="p-4 md:p-6 bg-slate-800 border-t border-slate-700 shadow-xl">
        <div className="flex gap-3 max-w-4xl mx-auto">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSend()}
            placeholder={apiKey ? "Ask about your form, recovery, or next workout..." : "Set API key to chat..."}
            className="flex-1 bg-slate-900 border border-slate-600 rounded-xl px-5 py-4 focus:ring-2 focus:ring-blue-500 outline-none text-white text-lg placeholder-slate-500 transition-all"
            disabled={!canSend}
          />
          <button
            onClick={handleSend}
            disabled={!canSend}
            className="bg-blue-600 hover:bg-blue-500 text-white font-bold px-8 rounded-xl transition-all shadow-lg hover:shadow-blue-500/20 disabled:opacity-50 disabled:cursor-not-allowed text-lg"
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
};