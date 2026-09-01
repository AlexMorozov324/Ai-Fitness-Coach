# Merge: Alex's `current-version` → `merge-stabilization`

**Date:** 2026-09-01
**Source:** `git@github.com:AlexMorozov324/Ai-Fitness-Coach.git`, branch `current-version`
**Merged commit:** `3ca3cd4` — *feat: seed initial body weight into weight history at registration*
**Conflicts:** none. Our branch was 15 commits ahead of the shared base (`8b9cc02`), his was 1, and
the files he touched were untouched on our side.

---

## What the feature does

A new user's body weight previously only reached `profiles.weight`. The weight trend chart,
`/api/analytics`, and the agent's `get_weight_trend` tool all read `body_weight_logs`, so a fresh
account's progress chart started blank until the first manual weigh-in — often weeks later.
Registration now optionally seeds that first log entry, so day one is on the chart.

## Backend changes (from Alex)

| File | Change |
|---|---|
| `backend/src/services/userOnboarding.ts` | **New.** `createUserWithOnboarding()` writes the user, profile, and first `body_weight_logs` row in a single `db.transaction` — a failure can't leave a user without a profile. Also exports `normalizeIsoDate()` (accepts `YYYY-MM-DD` or a full ISO timestamp, rejects impossible days like `2026-02-31` instead of rolling them into March) and `isValidWeightKg()` (0 < kg ≤ 500, finite, must be a number). The weight-log write is an upsert on `(user_id, date)`, so a retried signup or an import updates instead of duplicating. |
| `backend/src/services/userOnboarding.test.ts` | **New.** 13 tests: seeding, profile mirroring, ISO normalization, today-fallback, no-weight case, upsert-not-duplicate, and transaction rollback on a taken username. |
| `backend/src/db/schema.sql` | `body_weight_logs` gains `source TEXT NOT NULL DEFAULT 'manual'`. Onboarding rows are tagged `'onboarding'`. |
| `backend/src/db/client.ts` | New `runMigrations()` called from `initDb()`. `schema.sql` is `CREATE TABLE IF NOT EXISTS` only, so new columns never reach an existing DB — this adds `source` via `ALTER TABLE` if `PRAGMA table_info` says it's missing. Idempotent; runs every boot. |
| `backend/src/routes/auth.ts` | `POST /api/auth/register` now accepts optional `onboardingWeightKg` and `onboardingDate`, validates both (400 on bad values), and delegates user creation to `createUserWithOnboarding()`. |
| `.gitignore` | Ignores poster/report artifacts: `poster.png`, `poster.jpg`, `college-logo.png`, `/*.docx`, `~$*.docx`. |

## Frontend changes (added during this merge)

Alex's fields had no caller, so the feature was dead on arrival. Wired through the three layers:

- `frontend/src/views/AuthView.tsx` — optional **"Current Weight (kg)"** number input in the
  register-only block, with a one-line hint. Submits `undefined` when left blank.
- `frontend/src/App.tsx` — `handleRegister` takes an optional 4th `weightKg` param.
- `frontend/src/lib/api.ts` — `register()` sends `onboardingWeightKg`. `JSON.stringify` drops the
  key when it's `undefined`, so the payload is unchanged for users who skip the field.

No `onboardingDate` input: the backend defaults to today, which is what a signup form means anyway.
No client-side range check: the backend returns 400 and the form's existing red banner shows it.

## API contract change

`POST /api/auth/register` — two new **optional** body fields. Existing clients are unaffected.

```jsonc
{
  "username": "user1",
  "password": "pass123",
  "displayName": "User One",
  "onboardingWeightKg": 82.5,          // optional, 0 < n <= 500
  "onboardingDate": "2026-08-13"       // optional, ISO date or timestamp, defaults to today
}
```

## Migration note

Existing `gym_trainer.db` files pick up the `source` column automatically on the next backend boot
(logged as `[Migration] Added body_weight_logs.source`). No manual step, no data loss.

## Verification run

- `npm run typecheck` — clean, both workspaces.
- `npm test` — backend 36/36 (including the 13 new onboarding tests), frontend 47/47.
