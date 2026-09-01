# AI Gym Trainer

A web app that replaces a personal trainer. It watches you work out through your webcam, **counts reps and critiques your form in real time** using on-device pose estimation, and speaks coaching cues aloud. It pairs this with a **LangGraph AI coach agent** that knows your full training history, generates and auto-adjusts workout programs, tracks nutrition, body weight and daily readiness — and can proactively reach out via a Telegram bot.

No video ever leaves your device: pose estimation runs entirely in the browser.

## Project summary

Our project is an autonomous AI fitness coach that provides real-time feedback during workouts and builds a personalized training plan. Instead of only logging reps, it continuously evaluates how the user is moving and performing, detects signs of fatigue or unsafe technique, and intervenes immediately with guidance (e.g., adjust form, stop the set, reduce intensity). In parallel, it acts as a motivational coach: it adapts its encouragement to the user’s personality and goals, knows when to push, when to slow down, and uses progress milestones to keep the user engaged and consistent. Based on each session’s performance and adherence, it updates the next workouts to match the user’s current level and needs.


---

## Main Features

- **Live camera workouts** — real-time rep counting and form feedback for **7 exercises** (Squat, PushUp, ShoulderPress, Lunge, BicepCurl, LateralRaise, TricepDip), with spoken coaching cues, per-set targets, rest timers and a session summary.
- **Form-fault rejection** — bad reps don't count: squat chest-collapse, push-up hip sag, lunge lean, half reps and "wrong exercise" movements are detected and coached.
- **Agentic AI coach (chat)** — a LangGraph ReAct agent (OpenAI `gpt-5-nano`) with **15 database-backed tools**: it reads your live profile/sessions/nutrition/weight data and can log meals, log weight, save check-ins, update your profile, save programs and run auto-regulation — conversationally.
- **AI program generation** — a personalized workout program from your intake form (age, goals, equipment, injuries), constrained to the 7 camera-trackable exercises.
- **Automatic progressive overload** — a deterministic (non-AI) rule adjusts reps after every session: hit 100% of target in 2 of the last 3 sessions → +1 rep; average completion < 75% → −1 rep.
- **AI post-session debrief** — compares today's session to the previous one plus your morning readiness check-in.
- **Nutrition** — free-text meal logging with AI macro estimation, AI-calculated daily targets, full-day meal-plan generation.
- **Analytics** — streaks, personal bests, reps-over-time charts, body-weight trend, muscles-trained-this-week.
- **Telegram bot (optional)** — account linking, `/program` `/checkin` `/debrief` `/weight` `/log` `/nutrition`, free-text + Whisper voice chat, and 10 cron-based proactive coaching jobs (reminders, injury follow-ups, weekly check-ins, monthly reports…).

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 19, TypeScript (strict), Vite 6, Tailwind CSS (CDN), Recharts |
| Computer vision | MediaPipe PoseLandmarker (lite, 33 landmarks) — fully client-side |
| Voice | Web Speech API (`speechSynthesis`) — Chrome/Edge |
| Backend | Node.js, Express 4, TypeScript (tsx watch in dev) |
| Database | SQLite via better-sqlite3 (single file: `gym_trainer.db`) |
| AI | OpenAI `gpt-5-nano` everywhere; LangGraph `createReactAgent` for the web coach; OpenAI function-calling for Telegram; Whisper for voice notes |
| Testing | Vitest (backend unit/contract tests + frontend pose-analyzer tests + opt-in live LLM evals) |

## Architecture Overview

npm-workspaces monorepo:

```
Gym_Trainer/
├── frontend/               React SPA (port 3000, Vite proxies /api → 4000)
│   └── src/
│       ├── views/          Auth, Dashboard, LiveSession, Chat, Analytics,
│       │                   Profile, ProgramBuilder, ProgramsLibrary
│       └── lib/            api.ts (typed client), auth.ts, pose.ts (analyzers)
├── backend/                Express REST API (port 4000)
│   └── src/
│       ├── routes/         auth, profile, sessions, ai, chat, checkins,
│       │                   weight, analytics, nutrition, programs
│       ├── services/       coachAgent (LangGraph), agentTools (15 tools),
│       │                   aiService, autoRegulate, telegram, proactive
│       ├── prompts/        *.txt system prompts
│       └── db/             schema.sql + better-sqlite3 client
├── docs/                   design docs, agent explanation, testing guide
└── gym_trainer.db          SQLite database (created on first run, gitignored)
```

**Live workout flow:** webcam → MediaPipe pose landmarks per frame (throttled ~15 fps) → per-exercise analyzer computes joint angles → a finite state machine (`CHECKIN → LOADING → ANNOUNCING → WARMUP → WAITING_READY → EXERCISE_INTRO → IN_SET → RESTING → FINISHED → DEBRIEFING`) counts reps, rejects bad form and speaks cues → session is POSTed to the backend, which stores it, runs auto-regulation, and generates an AI debrief.

**Rep counting:** each exercise has two angle thresholds forming a ≥25° hysteresis band (e.g. squat: knee < 140° = "down", knee > 165° = rep counted). Phase changes and form faults are debounced over 2 consecutive frames (~133 ms) so single-frame MediaPipe jitter can never count or reject a rep. Depth is two-tier: count leniently, coach strictly ("Go deeper!" advisories that don't block the count). All mutable session state lives in refs — never React state — inside the rAF loop.

**Anti-hallucination guardrail:** the agent's `save_workout_program` tool enforces a 7-value zod enum for exercise names, because every programmed exercise must map to a pose analyzer the camera supports. The schema — not the prompt — is the last line of defense.

## Prerequisites

- **Node.js 20+** (developed on v22)
- **Google Chrome or Microsoft Edge** (Web Speech API for voice coaching)
- A **webcam**
- An **OpenAI API key**
- Internet access on first camera use (MediaPipe wasm + model load from CDN)

## Installation

```bash
npm install                # from the repo root — installs both workspaces

# Windows:
copy .env.example .env
# Mac/Linux:
cp .env.example .env
```

Edit `.env` and set at minimum:

```
OPENAI_API_KEY=sk-...      # required for all AI features
JWT_SECRET=any-long-random-string
```

`TELEGRAM_BOT_TOKEN` is optional — without it the app runs fully, just without the Telegram bot.

## Running

```bash
npm run dev        # frontend (http://localhost:3000) + backend (port 4000)
```

> The backend takes ~15–20 s to start (LangChain imports). Wait for
> `Backend running on http://localhost:4000` in the terminal.

Individual pieces:

```bash
npm run frontend   # Vite dev server only
npm run backend    # Express API only (tsx watch)
```

## Tests, Type Checking, Build

```bash
npm test           # backend suite (agent tools, auto-regulation, contracts)
                   # + frontend suite (pose analyzers / rep-counting FSM)
npm run typecheck  # tsc --noEmit for both workspaces (both strict)
npm run build      # production build of both workspaces

npm run test:evals # OPT-IN live LLM evals (real OpenAI calls, costs money):
                   # requires RUN_LLM_EVALS=1 and OPENAI_API_KEY — see
                   # docs/AI_AGENT_TESTING.md
```

## Using the App (first time)

1. Open http://localhost:3000 and **register** (username + password ≥ 4 chars).
2. You land on the **Coach Intake Form** — fill in age/height/weight, experience, equipment, training days, goal, and any injuries, then **Save & Generate Program**. The AI builds your program (~5–10 s).
3. On the Dashboard press **Start Workout**.
4. Fill in the pre-session **check-in** (sleep/energy/soreness), allow **camera access**.
5. Follow the voice-guided warmup, then position yourself per the on-screen tips and **raise both hands** to start each set.
6. Do your reps — the counter, live joint-angle overlay and voice cues react in real time. End early anytime with **End Early**.
7. After the last set: session summary → **Save & Get Debrief** → AI debrief + any automatic program adjustments.

### Camera setup

- **Squat / Lunge / PushUp / TricepDip:** camera to your **side**, full body in frame.
- **ShoulderPress / BicepCurl / LateralRaise:** **face** the camera, upper body in frame.
- 2–3 m from the camera, good even lighting, no strong backlight.

## Known Limitations

- **Single person** — the pose model tracks one person (`numPoses: 1`); a second person in frame can confuse tracking.
- **Camera angle matters** — analyzers assume the documented orientation (side vs front). Wrong orientation pauses counting with a hint rather than guessing.
- **Model/wasm from CDN** — first camera session needs internet. If it fails you get a "Camera Unavailable" screen with retry.
- **Voice needs Chrome/Edge** — Firefox/Safari lack the Web Speech API used for cues (counting still works).
- **AI features need a valid OpenAI key** — without it, auth/tracking/analytics still work; program generation, chat, debriefs and macro estimation fail with clear error messages.
- **Telegram vulnerabilities** — `node-telegram-bot-api`'s legacy `request` dependency chain has known advisories (no non-breaking fix available); the bot only talks to Telegram's own API. Upgrade to v1.x is a future task.
- Rep thresholds were calibrated on live webcam testing; unusual body proportions or extreme camera angles may need tuning in `frontend/src/lib/pose.ts` (`EXERCISE_CONFIG`).

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Camera Unavailable" screen | Allow camera for the site (padlock icon), close other apps using the camera, press **Try Again**. |
| No reps counted | Check orientation (side vs front per exercise), full required joints visible, better lighting. Watch the live angle overlay — it shows what the tracker sees. |
| Chat/program generation errors | Verify `OPENAI_API_KEY` in `.env`, restart `npm run dev`. |
| Backend never prints "running" | Port 4000 busy? Set `PORT` in `.env`. First start takes ~20 s. |
| No voice cues | Use Chrome or Edge. |
| Frontend loads, API calls fail | Backend still starting, or crashed — check the `[1]` lines in the terminal. |

## Presentation / Demo Guide

**Prep (before the audience arrives):**
1. `npm run dev`, wait for `Backend running on http://localhost:4000`.
2. Log in with a demo account that already has a program and 1–2 past sessions (so the Dashboard, Analytics and debrief comparison look alive).
3. Open http://localhost:3000 in Chrome, camera pre-authorized, room well lit, 2–3 m of clear space visible from the webcam.

**Flow (~8 min):**
1. **Dashboard** (30 s) — today's AI program, nutrition targets, stats.
2. **Live session** (3 min) — check-in → camera → skip through warmup → raise hands → do ~5 squats including one deliberately shallow ("Go deeper!") and one chest-collapsed rep (rejected, spoken feedback) → show the live angle overlay → End Early → summary → **Save & Get Debrief** → read the AI debrief aloud.
3. **Chat agent** (2 min) — ask *"I just had a chicken salad, log it. How's my protein today?"* (tool chaining: log_meal → get_nutrition_today), then *"How many squats have I done all-time?"* (get_exercise_history).
4. **Analytics** (1 min) — streak, PBs, reps-over-time, muscles this week.
5. **Auto-regulation story** (1 min) — show the program's rep targets changed after the session; explain the deterministic 2-of-3 rule.
6. **Telegram** (optional, 30 s) — send `/program` or a voice note from your phone.

**If something fails live:** camera failure shows a retry screen (demo continues with Chat + Analytics); AI failure shows clear error banners while camera tracking keeps working — both are honest fallbacks, not crashes.

## Documentation

- [docs/design.txt](docs/design.txt) — full system design with file:line citations
- [docs/agent_explain.txt](docs/agent_explain.txt) — how the LangGraph agent works
- [docs/AI_AGENT_TESTING.md](docs/AI_AGENT_TESTING.md) — the 3-layer agent testing strategy
- [docs/PROJECT_HANDOFF.txt](docs/PROJECT_HANDOFF.txt) — technical handoff / interview prep
