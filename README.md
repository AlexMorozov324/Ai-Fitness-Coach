# AI Gym Trainer

An autonomous AI fitness coach that watches you work out through your webcam. It **counts your reps
and critiques your form in real time** using on-device pose estimation, speaks coaching cues aloud,
and pairs that with a **LangGraph agent** that knows your entire training history — generating
programs, auto-adjusting them after every session, tracking nutrition, body weight and daily
readiness, and reaching out proactively over Telegram.

Rather than just logging reps, it evaluates *how* you are moving: it rejects cheated reps and says
why they didn't count, detects fatigue and unsafe technique, and adapts the next workout to the
level you actually trained at.

> **No video ever leaves your device.** Pose estimation runs entirely in the browser — only rep
> counts and session summaries are sent to the backend.

---

## Key Features

- **Live camera workouts** — real-time rep counting and form feedback for **7 exercises** (Squat,
  PushUp, ShoulderPress, Lunge, BicepCurl, LateralRaise, TricepDip), with spoken cues, per-set
  targets, rest timers and a session summary.
- **Form-fault rejection** — bad reps don't count. Squat chest-collapse, push-up hip sag, lunge
  lean, half reps and wrong-exercise movements are detected, rejected, and explained out loud.
- **Agentic AI coach** — a LangGraph ReAct agent with **15 database-backed tools**. It reads your
  live profile, sessions, nutrition and weight data, and can log meals, log weight, save check-ins,
  update your profile, save programs and run auto-regulation — conversationally.
- **AI program generation** — a personalized program built from your intake form (age, goals,
  equipment, injuries), constrained to the 7 camera-trackable exercises.
- **Automatic progressive overload** — a deterministic, non-AI rule adjusts targets after every
  session: hit 100% of target in 2 of the last 3 sessions → +1 rep; average completion below 75%
  → −1 rep.
- **AI post-session debrief** — compares today's session against your previous one and your morning
  readiness check-in.
- **Nutrition** — free-text meal logging with AI macro estimation, AI-calculated daily targets and
  full-day meal-plan generation.
- **Analytics** — streaks, personal bests, reps over time, body-weight trend, muscles trained this
  week.
- **Telegram bot** *(optional)* — account linking, `/program` `/checkin` `/debrief` `/weight`
  `/log` `/nutrition`, free-text and Whisper voice chat, plus 10 cron-based proactive coaching jobs.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 19, TypeScript (strict), Vite 6, Tailwind CSS, Recharts |
| Computer vision | MediaPipe PoseLandmarker (lite, 33 landmarks) — fully client-side |
| Voice | Web Speech API (`speechSynthesis`) — Chrome/Edge |
| Backend | Node.js, Express 4, TypeScript (strict) |
| Database | SQLite via better-sqlite3 (single file) |
| AI | OpenAI `gpt-5-nano`; LangGraph `createReactAgent` for the web coach; OpenAI function-calling for Telegram; Whisper for voice notes |
| Testing | Vitest — backend unit/contract tests, frontend pose-analyzer tests, opt-in live LLM evals |

---

## Architecture

```mermaid
flowchart TB
    subgraph Browser["🖥️ Browser — nothing leaves the device"]
        CAM[Webcam stream]
        MP["MediaPipe PoseLandmarker<br/>33 landmarks @ ~15fps"]
        AN["Per-exercise analyzers<br/>joint angles + hysteresis"]
        FSM["LiveSession state machine<br/>counts reps, rejects bad form"]
        TTS["Web Speech API<br/>spoken coaching cues"]
        UI["React SPA<br/>Dashboard · Chat · Analytics · Programs"]
        CAM --> MP --> AN --> FSM --> TTS
        FSM --> UI
    end

    subgraph Server["⚙️ Express API — :4000"]
        R["10 routers<br/>auth · profile · sessions · ai · chat<br/>checkins · weight · analytics · nutrition · programs"]
        AG["LangGraph ReAct agent<br/>15 DB-backed tools"]
        AI["aiService<br/>programs · debriefs · macros"]
        AR["autoRegulate<br/>deterministic, no AI"]
        TG["Telegram bot<br/>+ 10 cron jobs (optional)"]
    end

    DB[("SQLite<br/>gym_trainer.db")]
    OA["OpenAI API<br/>gpt-5-nano · Whisper"]

    UI -->|"REST /api · JWT"| R
    R --> AG --> DB
    R --> AI --> OA
    R --> AR --> DB
    R --> DB
    AG --> OA
    TG --> AI
    TG --> DB
```

Rep counts and summaries are the only things that cross the network boundary — the video frames
never do.

### Live session state machine

Each workout is driven by an explicit finite state machine, so every failure mode has an honest
screen instead of a crash or a silent no-op:

```mermaid
stateDiagram-v2
    [*] --> CHECKIN
    CHECKIN --> LOADING: sleep / energy / soreness logged
    LOADING --> NO_PROGRAM: no active program
    LOADING --> CAMERA_ERROR: denied · missing · model load failed
    LOADING --> ANNOUNCING: camera + program ready
    CAMERA_ERROR --> LOADING: Try Again
    ANNOUNCING --> WARMUP
    WARMUP --> WAITING_READY
    WAITING_READY --> EXERCISE_INTRO: both hands raised
    EXERCISE_INTRO --> IN_SET
    IN_SET --> RESTING: set target reached
    RESTING --> WAITING_READY: more sets remain
    IN_SET --> FINISHED: last set / End Early
    RESTING --> FINISHED: last set / End Early
    FINISHED --> DEBRIEFING: Save & Get Debrief
    DEBRIEFING --> [*]
    NO_PROGRAM --> [*]
```

Ending early with zero logged sets does **not** save a session.

### How rep counting works

Each exercise defines two angle thresholds forming a **≥25° hysteresis band** — for a squat, knee
angle below 140° is "down" and above 165° counts the rep. Phase changes and form faults are
debounced across 2 consecutive frames (~133 ms), so a single frame of MediaPipe jitter can never
count or reject a rep. Depth is two-tier: count leniently, coach strictly — "Go deeper!" is an
advisory that doesn't block the count.

All mutable session state lives in refs, never React state, because the analysis runs inside a
`requestAnimationFrame` loop where a stale closure would silently freeze the counter.

**Anti-hallucination guardrail:** the agent's `save_workout_program` tool validates exercise names
against a 7-value enum, because every programmed exercise must map to a pose analyzer the camera
supports. The schema — not the prompt — is the last line of defense.

---

## Getting Started

### Prerequisites

- **Node.js 20+** (developed on v22)
- **Google Chrome or Microsoft Edge** — the Web Speech API powers the voice coaching
- A **webcam**
- An **OpenAI API key**
- Internet access on first camera use (MediaPipe wasm + model load from CDN)

### Installation

```bash
git clone https://github.com/AlexMorozov324/Ai-Fitness-Coach.git
cd Ai-Fitness-Coach
npm install                # installs both workspaces

cp .env.example .env       # Windows: copy .env.example .env
```

Edit `.env` and set at minimum:

```bash
OPENAI_API_KEY=sk-...              # required for all AI features
JWT_SECRET=any-long-random-string  # 32+ characters
```

`TELEGRAM_BOT_TOKEN` is optional — without it the app runs fully, just without the Telegram bot.

### Running

```bash
npm run dev        # frontend (http://localhost:3000) + backend (:4000)
```

> The backend takes ~15–20 s to start because of the LangChain imports. Wait for
> `Backend running on http://localhost:4000`.

```bash
npm run frontend   # Vite dev server only
npm run backend    # Express API only
```

### Tests, type checking, build

```bash
npm test           # backend suite (agent tools, auto-regulation, contracts)
                   # + frontend suite (pose analyzers / rep-counting FSM)
npm run typecheck  # tsc --noEmit for both workspaces (both strict)
npm run build      # production build of both workspaces
npm run test:evals # OPT-IN live LLM evals — real OpenAI calls, costs money.
                   # Requires RUN_LLM_EVALS=1 and OPENAI_API_KEY.
```

---

## Usage

### First workout

1. Open http://localhost:3000 and **register**.
2. Fill in the **Coach Intake Form** — age, height, weight, experience, equipment, training days,
   goal, injuries — then **Save & Generate Program**. The AI builds your program in ~5–10 s.
3. On the Dashboard press **Start Workout**.
4. Complete the pre-session **check-in** (sleep, energy, soreness) and allow **camera access**.
5. Follow the voice-guided warmup, position yourself per the on-screen tips, and **raise both hands**
   to start each set.
6. Do your reps — the counter, live joint-angle overlay and voice cues react in real time. **End
   Early** stops any time.
7. After the last set: session summary → **Save & Get Debrief** → AI debrief plus any automatic
   program adjustments.

### Camera setup

| Exercise | Camera position |
|---|---|
| Squat, Lunge, PushUp, TricepDip | To your **side**, full body in frame |
| ShoulderPress, BicepCurl, LateralRaise | **Facing** you, upper body in frame |

Stand 2–3 m from the camera with even lighting and no strong backlight.

### Talking to the coach

The chat agent chains tools automatically:

```
You:  "I just had a chicken salad, log it. How's my protein today?"
      → log_meal → get_nutrition_today

You:  "How many squats have I done all-time?"
      → get_exercise_history
```

### Calibrating rep thresholds

Recorded landmark fixtures live in `frontend/fixtures/`. Replay one against the current thresholds,
or grid-search for better ones:

```bash
npx tsx frontend/scripts/replay.ts frontend/fixtures/pushup-set1.json --expect 8
npx tsx frontend/scripts/replay.ts frontend/fixtures/pushup-set1.json --expect 8 --sweep
```

---

## Project Structure

npm-workspaces monorepo:

```
.
├── frontend/                  React SPA — Vite proxies /api → :4000
│   ├── src/
│   │   ├── views/             Auth · Dashboard · LiveSession · Chat · Analytics
│   │   │                      Profile · ProgramBuilder · ProgramsLibrary
│   │   └── lib/               pose.ts (analyzers + thresholds), api.ts (typed
│   │                          client), auth.ts, replay.ts, poseRecording.ts
│   ├── fixtures/              recorded landmark sets for offline calibration
│   └── scripts/replay.ts      threshold replay / sweep CLI
├── backend/
│   └── src/
│       ├── routes/            10 Express routers under /api
│       ├── services/          coachAgent (LangGraph), agentTools (15 tools),
│       │                      aiService, autoRegulate, muscleGroups,
│       │                      telegram, proactive
│       ├── prompts/           system prompts as .txt — never hardcoded
│       ├── middleware/        auth (JWT), asyncHandler, errorHandler
│       └── db/                schema.sql + better-sqlite3 client
├── .env.example
└── package.json               workspace root
```

---

## Known Limitations

- **Single person** — the pose model tracks one person; a second person in frame can confuse it.
- **Camera angle matters** — analyzers assume the documented orientation. A wrong orientation pauses
  counting with a hint rather than guessing.
- **Model loads from a CDN** — the first camera session needs internet. Failure shows a "Camera
  Unavailable" screen with retry.
- **Voice needs Chrome or Edge** — Firefox and Safari lack the Web Speech API. Rep counting still
  works.
- **AI features need a valid OpenAI key** — without one, auth, tracking and analytics still work;
  program generation, chat, debriefs and macro estimation fail with clear error messages.
- **Threshold calibration** — thresholds were tuned on live webcam testing. Unusual body proportions
  or extreme camera angles may need tuning in `EXERCISE_CONFIG` (`frontend/src/lib/pose.ts`).
- **Telegram dependency advisories** — `node-telegram-bot-api`'s legacy `request` chain has known
  advisories with no non-breaking fix. The bot only talks to Telegram's own API.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Camera Unavailable" screen | Allow camera access for the site, close other apps using the camera, press **Try Again**. |
| No reps counted | Check orientation (side vs facing), make sure the required joints are visible, improve lighting. The live angle overlay shows exactly what the tracker sees. |
| Chat or program generation errors | Verify `OPENAI_API_KEY` in `.env`, then restart `npm run dev`. |
| Backend never prints "running" | Port 4000 may be busy — set `PORT` in `.env`. First start takes ~20 s. |
| No voice cues | Use Chrome or Edge. |
| Frontend loads but API calls fail | The backend is still starting, or it crashed — check the backend output in the terminal. |

---

## Contributors

- **Yarden Zur**
- **Alex Morozov**
