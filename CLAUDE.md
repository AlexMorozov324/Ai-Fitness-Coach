# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Quick Start

```bash
npm install                   # Install all workspace dependencies (root, frontend, backend)
cp .env.example .env          # Create .env, then fill in real keys (see below)
npm run dev                   # Run frontend (Vite, :3000) + backend (tsx watch, :4000) concurrently
```

Individual workspaces:
```bash
npm run frontend              # Frontend only (vite)
npm run backend               # Backend only (tsx watch src/server.ts)
npm run build                 # Build both (vite build + tsc)
```

There is **no test suite, linter, or typecheck script** wired up. Backend type errors only surface on `npm run build` (tsc). The DB (`gym_trainer.db`) is created/migrated automatically on backend boot — `schema.sql` runs with `CREATE TABLE IF NOT EXISTS` every start (additive-only migrations).

## Environment Variables

```
OPENAI_API_KEY=...        # Required — the ONLY LLM used anywhere (model: gpt-5-nano)
GEMINI_API_KEY=...        # Optional/legacy — only embeddings.ts uses it, and that code is dead
JWT_SECRET=...            # Required — JWT signing secret
TELEGRAM_BOT_TOKEN=...    # Optional — enables Telegram bot + proactive coaching cron
PORT=4000                 # Optional — backend port, defaults to 4000
```

Naming gotcha: `.env.example` presents `GEMINI_API_KEY` as the primary key, but **every live AI call uses `OPENAI_API_KEY`** (`gpt-5-nano`). `GEMINI_API_KEY` is only referenced by `services/embeddings.ts`, which has no callers (RAG was removed April 2026).

## Architecture

npm-workspaces monorepo, single backend Node process. Two surfaces: a React web app and an optional Telegram bot.

- `frontend/` — React 19 + TypeScript + Vite. `"type": "module"`. Tailwind via CDN (no CSS files). MediaPipe pose detection, Recharts.
- `backend/` — Express + better-sqlite3 + LangGraph. `"type": "commonjs"`, **`tsconfig` uses `module/moduleResolution: Node16`** — this is deliberate so the subpath import `@langchain/langgraph/prebuilt` resolves. Don't change it casually.
- DB is a single SQLite file `gym_trainer.db` at repo root, in-process via better-sqlite3 (synchronous, WAL mode, no pool).

There are two long, accurate, file:line-cited design docs in the repo root — **read these before any non-trivial change**:
- `design.txt` — full system design (LiveSession/MediaPipe pipeline, backend, schema, flows, known risks).
- `agent_explain.txt` — deep dive on the LangGraph coach agent and its 15 tools.

### The 7 trackable exercises

`Squat`, `PushUp`, `ShoulderPress`, `Lunge`, `BicepCurl`, `LateralRaise`, `TricepDip`.

These are the **only** valid exercise names, enforced in three places that must stay in sync:
1. `EXERCISE_ANALYZERS` map — `frontend/src/views/LiveSessionView.tsx` (~line 86)
2. Zod `EXERCISE_ENUM` — `backend/src/services/agentTools.ts` (~line 10)
3. The system prompt — `backend/src/prompts/agent_prompt.txt`

Adding an exercise means: a new analyzer in `frontend/src/lib/pose.ts`, registering it in the map above, adding it to the Zod enum + `MUSCLE_GROUPS`, and updating `agent_prompt.txt` + `expert_prompt.txt`.

### Backend (Express + SQLite)

`backend/src/server.ts` boots Express, runs `initDb()`, then `startTelegramBot()` and (only if the bot started) `startProactiveService(bot)`. All routes are `/api/*` and (except auth) require `Authorization: Bearer <jwt>`; the `authMiddleware` puts `req.user.userId` on the request.

Routers: `auth`, `profile`, `sessions`, `ai`, `checkins`, `chat`, `weight`, `analytics`, `nutrition`, `programs`.

**AI services** (`backend/src/services/`):
- `aiService.ts` — all non-agent OpenAI calls: `generateProgram` (intake/program gen), `generateDebrief` (post-session feedback), `generateMealPlan`, `calculateNutritionTargets`, plus the **legacy `chat()`** (single-turn, used only by Telegram now) and `extractFacts`. (This file was formerly `gemini.ts`.)
- `coachAgent.ts` — wraps LangGraph `createReactAgent`. Powers **web chat** (`POST /api/ai/chat`). Builds a messages array (stale-snapshot seed → AI ack → last 12 turns → user msg) and invokes with `recursionLimit: 8`.
- `agentTools.ts` — `buildTools(userId)` returns 15 Zod-typed tools (8 read / 5 write / 2 program). **`userId` is captured by closure, never a tool parameter** — so the LLM cannot target another user. Destructive SQL additionally carries `AND user_id = ?`.
- `autoRegulate.ts` — pure JS, no AI. Last-3-sessions progressive overload: ≥2/3 sessions hit ≥100% target reps → +1 rep; avg <75% → -1 rep.
- `telegram.ts` — Telegram bot (long-polling); routes text + Whisper-transcribed voice through the **legacy `chat()`**, not the agent.
- `proactive.ts` — node-cron motivational nudges via Telegram; `proactive_log` dedupes.
- `embeddings.ts` — **dead code** (RAG removed; `exercises_kb` table has 0 rows). Don't build on it.

System prompts live in `backend/src/prompts/*.txt` (`agent_prompt`, `chat_prompt`, `expert_prompt`, `trainer_prompt`) — never hardcode prompts in route/service files.

### The coach agent (web chat)

`POST /api/ai/chat` → `invokeCoachAgent({ userId, message, history, profile, sessions })` → LangGraph ReAct loop (≤8 tool cycles). The agent **writes data without asking** by design — the prompt says to log meals/weight/check-ins when the user reports them. After a turn, if the agent called `save_workout_program`, the route reads it via `getSavedProgram()`, persists to `profiles.current_program`, and fires `calculateNutritionTargets` async. Both user + reply messages are persisted to `chat_messages` (`source='web'`).

### Frontend (React + MediaPipe)

Views in `frontend/src/views/`: `AuthView`, `ProfileView`, `DashboardView`, `LiveSessionView` (core), `ChatView`, `AnalyticsView`, `ProgramsLibraryView`, `ProgramBuilderView`.

All backend calls go through the typed client `frontend/src/lib/api.ts` (handles JWT headers and auto-logout on 401). Auth token helpers in `lib/auth.ts` (localStorage). Pose analyzers + drawing in `lib/pose.ts`.

### LiveSession state machine (the hardest moving part)

`CHECKIN → LOADING → ANNOUNCING → (WARMUP) → WAITING_READY → EXERCISE_INTRO → IN_SET → RESTING → … → FINISHED → DEBRIEFING`

(`RPE_INPUT` and `COOLDOWN` states exist but are bypassed in the current build.)

**Critical pattern — no stale closures in the rAF loop.** `startDetectionLoop()` runs via `requestAnimationFrame` and must read *all* mutable state through refs (`sessionStateRef.current`, `currentRepsRef.current`, etc.), never React state directly — a closure would capture stale values and count reps into the wrong exercise. `setSessionStateSync()` writes both React state and the ref. Any new mutable value used inside the loop needs a matching ref. The loop throttles inference to ~15fps (`DETECTION_INTERVAL_MS`), gates on landmark visibility, dispatches to the per-exercise analyzer, and tears down camera/rAF on `FINISHED`.

Pose analyzers (`pose.ts`) are pure functions using a hysteresis state machine: two angle thresholds with a ≥25° gap plus a 2-frame debounce, to absorb the MediaPipe-lite ±5° noise without counting fake reps.

`speak()` (TTS) attaches both a real `onend` and a `setTimeout` fallback behind a once-only flag — works around a Chrome/Safari bug where `cancel()`+`speak()` can drop `onend` and stall the state machine.

## Important Rules

1. **Exercise names** — exactly one of the 7 above; keep the three enforcement sites in sync.
2. **No stale closures in the rAF loop** — read mutable state via refs only.
3. **Styling** — Tailwind utility classes only (CDN). No CSS files; avoid inline `style={{}}` unless unavoidable.
4. **TypeScript strict mode** — no `any` without an explanatory comment.
5. **Prompts** — in `backend/src/prompts/*.txt`, not inline.
6. **Auth uses `username`, not email.**

## Testing Backend Routes Manually

```bash
# Register → returns JWT
curl -X POST http://localhost:4000/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"username":"user1","password":"pass123","displayName":"User One"}'

# Agent chat (web)
curl -X POST http://localhost:4000/api/ai/chat \
  -H "Authorization: Bearer <JWT>" -H "Content-Type: application/json" \
  -d '{"message":"I had 2 eggs, how much protein do I have left?","history":[]}'
```

## Known Drift / Tech Debt (from design.txt §10)

- `agent_prompt.txt` may still mention a removed `search_exercise_knowledge` tool — cosmetic, can cause a "tool not found" if the model tries it.
- `exercises_kb` table + `embeddings.ts` are dead (RAG retired); safe to drop with a migration.
- `.env.example` mislabels the primary key as `GEMINI_API_KEY`.
- `autoRegulate` runs only when explicitly triggered (agent tool / program save), **not** automatically after each session.
- Telegram still uses the legacy single-turn `chat()` (no write tools); migrating it to `invokeCoachAgent` would give it all 15 tools.
- Single Node process (Express + LangGraph + cron + bot share one event loop); no streaming on `/api/ai/chat`.

---

**Node Version:** v22.13.1
**LLM:** OpenAI `gpt-5-nano` everywhere.
