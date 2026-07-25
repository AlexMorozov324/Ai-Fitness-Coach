# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Quick Start

```bash
npm install                   # Install all dependencies (npm workspaces)
cp .env.example .env          # Create .env and fill in required keys
npm run dev                   # Frontend (port 3000) + backend (port 4000) concurrently
```

Other commands:
```bash
npm run frontend              # Frontend only (Vite dev server, port 3000)
npm run backend               # Backend only (tsx watch, port 4000) — takes ~20s to boot (LangChain imports)
npm run build                 # Production build of both workspaces
npm test                      # Backend suite + frontend pose-analyzer suite (no network, no API key)
npm run typecheck             # tsc --noEmit for both workspaces (both are strict)
npm run test:evals            # Live LLM evals — opt-in only: RUN_LLM_EVALS=1 + OPENAI_API_KEY (costs money)
```

## Environment Variables

`.env` lives in the repo root (copy from `.env.example`):
```
OPENAI_API_KEY=...        # Required — ALL AI features (agent, program gen, debriefs, macros, Whisper)
JWT_SECRET=...            # Required — JWT signing secret (32+ char random string)
TELEGRAM_BOT_TOKEN=...    # Optional — enables Telegram bot + proactive coaching cron jobs
PORT=4000                 # Optional — defaults to 4000
```
There is **no Gemini usage** anywhere. The old embeddings/RAG module was removed (archived in `_archive/`, gitignored) — the LangGraph tool-calling agent replaced it.

## Architecture

Monorepo (npm workspaces): `frontend/` (React 19 + TS strict + Vite; proxies `/api` → 4000) and `backend/` (Express 4 + better-sqlite3 + TS strict). Single SQLite file `gym_trainer.db` in the repo root (gitignored).

### Backend

Routes (all under `/api/`, JWT auth via `middleware/auth.ts` except `/api/auth`):
`auth` (register/login → JWT), `profile`, `sessions` (stores workouts + runs auto-regulation + AI debrief), `ai` (program generation + LangGraph chat agent), `programs` (library), `checkins`, `weight`, `analytics`, `nutrition`, `chat` (history).

**Services** (`backend/src/services/`):
- `coachAgent.ts` — LangGraph `createReactAgent` (OpenAI `gpt-5-nano`), recursion limit 8 with graceful `GraphRecursionError` fallback.
- `agentTools.ts` — the 15 DB-backed tools + `EXERCISE_ENUM` (the 7-value zod enum that is the anti-hallucination guardrail for program exercise names).
- `aiService.ts` — plain OpenAI calls: program generation (with output validation against the 7-exercise set), Telegram function-calling chat, debriefs, meal plans, macro/nutrition-target estimation, fact extraction ("coach notes").
- `autoRegulate.ts` — pure function, no AI: 100% target in 2 of last 3 sessions → +1 rep; avg < 75% → −1 rep.
- `muscleGroups.ts` — single source of truth for exercise→muscle mapping (used by analytics route AND agent tools; covered by a drift test).
- `telegram.ts`, `proactive.ts` — bot + 10 cron jobs. Only started when `TELEGRAM_BOT_TOKEN` is set.

**Async route handlers MUST be wrapped** in `middleware/asyncHandler.ts` (or use try/next) — Express 4 does not catch async rejections and an unhandled one kills the process.

### Frontend

Views in `frontend/src/views/`: `AuthView`, `ProfileView` (intake form), `DashboardView`, `LiveSessionView` (core feature), `ChatView`, `AnalyticsView`, `ProgramsLibraryView`, `ProgramBuilderView`. State-based routing in `App.tsx` (no router lib). Typed API client `lib/api.ts` (auto-logout on 401).

**Pose logic** is in `frontend/src/lib/pose.ts`: `EXERCISE_CONFIG` thresholds, per-exercise analyzer functions, MediaPipe runtime loader (`getPoseRuntime` — retries after a failed load), skeleton drawing. Unit-tested with synthetic landmark frames in `pose.test.ts`.

### LiveSession state machine

`CHECKIN → LOADING → (NO_PROGRAM | CAMERA_ERROR | ANNOUNCING) → WARMUP → WAITING_READY → EXERCISE_INTRO → IN_SET → RESTING → … → FINISHED → DEBRIEFING`

- `NO_PROGRAM`: no active program → honest empty state (no "free practice" that counts nothing).
- `CAMERA_ERROR`: camera denied/missing/stream-lost/model-load-failed → message + Try Again / Back.
- Ending early with zero logged sets does NOT save a session.

**Critical pattern — no stale closures in rAF:** all mutable state read inside the `requestAnimationFrame` loop lives in refs (`currentRepsRef` etc.), mirrored from React state on every update. Never read React state inside the rAF callback. Deferred speech callbacks are guarded by `unmountedRef`/`isSavingRef`.

## Important Rules

1. **Exercise names** — exactly `"Squat" | "PushUp" | "ShoulderPress" | "Lunge" | "BicepCurl" | "LateralRaise" | "TricepDip"` (7). Adding one requires: (a) analyzer in `pose.ts`, (b) `EXERCISE_ANALYZERS` + `EXERCISE_REQUIRED_JOINTS` + `PHASE_LABELS` + `EXERCISE_SETUP` in `LiveSessionView.tsx`, (c) `EXERCISE_ENUM` in `agentTools.ts`, (d) `MUSCLE_GROUPS` in `muscleGroups.ts`, (e) the prompts in `backend/src/prompts/`, (f) `AVAILABLE_EXERCISES` in `ProgramBuilderView.tsx` and `EXERCISE_COLORS` in `AnalyticsView.tsx`. Tests in `agentTools.test.ts` and `muscleGroups.test.ts` catch drift.
2. **Rep-counting thresholds** — tune only in `EXERCISE_CONFIG` (pose.ts). Keep the ≥25° hysteresis band (enforced by a test) and the 2-frame debounce.
3. **Styling** — Tailwind classes only (CDN in `frontend/index.html`).
4. **TypeScript strict in BOTH workspaces** — no `any` without an explanatory comment.
5. **Prompts** live in `backend/src/prompts/*.txt`, not hardcoded. A contract test verifies every tool name mentioned in `agent_prompt.txt` exists in the tool registry.
6. **Validate request bodies** — every route validates its inputs and returns 400 on bad payloads; keep it that way.

## Testing Backend Routes Manually

Auth uses `username` (not email):
```bash
curl -X POST http://localhost:4000/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"username":"user1","password":"pass123","displayName":"User One"}'

curl -X POST http://localhost:4000/api/ai/chat \
  -H "Authorization: Bearer <JWT>" -H "Content-Type: application/json" \
  -d '{"message":"How should I warm up?","history":[]}'
```

## Repository Hygiene

- `_archive/` (gitignored) holds retired code/notes — old embeddings/RAG module, import script, personal notes. Don't resurrect without reading `docs/PROJECT_HANDOFF.txt` first.
- `docs/` holds the real documentation (design, agent explanation, testing guide, handoff).
- Generated/ignored: `gym_trainer.db*`, `dist/`, `node_modules/`, `.env`, `.claude/`, `.idea/`.

---

**Last Updated:** 2026-07-25
**Node Version:** v22
