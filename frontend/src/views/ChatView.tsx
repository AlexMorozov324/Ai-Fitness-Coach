import { useState, useRef, useEffect } from "react";
import { api } from "../lib/api";
import { UserProfile, WorkoutSession, WorkoutProgram } from "../types";
import ReactMarkdown from "react-markdown";

interface ChatViewProps {
  userProfile: UserProfile | undefined;
  sessions: WorkoutSession[];
  onBack: () => void;
  onProgramSaved: (program: WorkoutProgram) => void;
}

interface Message {
  role: "user" | "model";
  text: string;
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

export const ChatView = ({ userProfile, sessions, onBack, onProgramSaved }: ChatViewProps) => {
  const welcomeMessage: Message = {
    role: "model",
    text: `Hi ${userProfile?.displayName || "Athlete"}! I'm your AI Coach. How are you feeling after your last workout? Any aches or pains I should know about?`,
  };

  const [messages, setMessages] = useState<Message[]>([welcomeMessage]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [lastError, setLastError] = useState<string>("");

  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scrollRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isLoading]);

  // Load web-only chat history from DB on mount
  useEffect(() => {
    api.getChatHistory()
      .then((history) => {
        if (history.length > 0) setMessages(history as Message[]);
      })
      .catch(() => { /* keep welcome message on error */ });
  }, []);

  const reloadHistory = async () => {
    const history = await api.getChatHistory();
    if (history.length > 0) setMessages(history as Message[]);
  };

  const handleSend = async () => {
    if (!input.trim() || isLoading) return;
    setLastError("");

    const userMsg = input.trim();
    // Optimistically show the user message immediately
    setMessages((prev) => [...prev, { role: "user", text: userMsg }]);
    setInput("");
    setIsLoading(true);

    try {
      const MAX_CHAT_TURNS = 12;
      // Prefer DB history as context; fall back to the locally rendered
      // messages if that call fails so one flaky request doesn't kill the send.
      let history: Message[];
      try {
        const dbHistory = await api.getChatHistory();
        history = (dbHistory as Message[]).slice(-MAX_CHAT_TURNS);
      } catch {
        history = messages.slice(-MAX_CHAT_TURNS);
      }

      const { reply, savedProgram } = await api.chat(userMsg, history, userProfile, sessions);
      if (savedProgram) onProgramSaved(savedProgram);
      // Reload from DB so Telegram messages and web messages are all in order.
      // If the reload itself fails, still show the reply we already have.
      try {
        await reloadHistory();
      } catch {
        setMessages((prev) => [...prev, { role: "model", text: reply }]);
      }
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : "Unknown error";
      console.error(error);
      setLastError(msg);
      setMessages((prev) => [
        ...prev,
        { role: "model", text: "Sorry — I couldn't reach the AI right now. Please try again." },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="flex flex-col h-screen bg-slate-900 text-white">
      <header className="bg-slate-800 p-4 border-b border-slate-700 flex items-center justify-between shadow-md">
        <button
          onClick={onBack}
          className="text-slate-400 hover:text-white font-medium transition-colors"
        >
          &larr; Back to Dashboard
        </button>
        <h1 className="font-bold text-lg text-blue-400">Coach AI</h1>
        <div className="w-8"></div>
      </header>

      {lastError && (
        <div className="bg-red-900/40 border-b border-red-500/40 text-red-100 p-3 text-sm flex justify-center">
          <span className="font-bold mr-2">Error:</span>{" "}
          <span className="opacity-90">{lastError}</span>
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
                        <a
                          {...props}
                          className="text-blue-400 hover:text-blue-300 underline font-semibold"
                          target="_blank"
                          rel="noopener noreferrer"
                        />
                      ),
                      p: ({ node, ...props }) => (
                        <p {...props} className="mb-3 text-lg leading-relaxed last:mb-0" />
                      ),
                      ul: ({ node, ...props }) => (
                        <ul {...props} className="list-disc pl-5 mb-3 space-y-1" />
                      ),
                      strong: ({ node, ...props }) => (
                        <strong {...props} className="font-bold text-white" />
                      ),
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
            placeholder="Ask about your form, recovery, or next workout..."
            className="flex-1 bg-slate-900 border border-slate-600 rounded-xl px-5 py-4 focus:ring-2 focus:ring-blue-500 outline-none text-white text-lg placeholder-slate-500 transition-all"
            disabled={isLoading}
          />
          <button
            onClick={handleSend}
            disabled={isLoading}
            className="bg-blue-600 hover:bg-blue-500 text-white font-bold px-8 rounded-xl transition-all shadow-lg hover:shadow-blue-500/20 disabled:opacity-50 disabled:cursor-not-allowed text-lg"
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
};
