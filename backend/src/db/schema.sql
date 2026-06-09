CREATE TABLE IF NOT EXISTS users (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  username         TEXT    NOT NULL UNIQUE,
  display_name     TEXT    NOT NULL,
  password_hash    TEXT    NOT NULL,
  telegram_chat_id TEXT    UNIQUE,
  created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS profiles (
  user_id              INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  age                  TEXT,
  height               TEXT,
  weight               TEXT,
  fitness_level        TEXT    DEFAULT 'Beginner',
  medical_issues       TEXT,
  available_equipment  TEXT    DEFAULT 'Bodyweight only',
  time_commitment      TEXT,
  goals                TEXT    NOT NULL DEFAULT '',
  current_program      TEXT,
  last_analysis_date   TEXT,
  ai_notes             TEXT,
  training_days        TEXT,
  daily_calories       REAL,
  daily_protein_g      REAL,
  daily_carbs_g        REAL,
  daily_fat_g          REAL,
  program_start_date   TEXT,
  updated_at           TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS workout_sessions (
  id                     TEXT    PRIMARY KEY,
  user_id                INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date                   TEXT    NOT NULL,
  total_duration_seconds INTEGER NOT NULL DEFAULT 0,
  program_name           TEXT,
  exercises              TEXT    NOT NULL DEFAULT '[]',
  created_at             TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_date ON workout_sessions(user_id, date DESC);

CREATE TABLE IF NOT EXISTS chat_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT    NOT NULL CHECK(role IN ('user', 'model')),
  text       TEXT    NOT NULL,
  source     TEXT    NOT NULL DEFAULT 'web' CHECK(source IN ('web', 'telegram')),
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_chat_user ON chat_messages(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS daily_checkins (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date           TEXT    NOT NULL,
  sleep_quality  INTEGER NOT NULL CHECK(sleep_quality BETWEEN 1 AND 5),
  energy_level   INTEGER NOT NULL CHECK(energy_level BETWEEN 1 AND 5),
  soreness_level INTEGER NOT NULL CHECK(soreness_level BETWEEN 1 AND 5),
  notes          TEXT,
  created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, date)
);

CREATE TABLE IF NOT EXISTS body_weight_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date       TEXT    NOT NULL,
  weight_kg  REAL    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, date)
);

CREATE INDEX IF NOT EXISTS idx_weight_user ON body_weight_logs(user_id, date DESC);

CREATE TABLE IF NOT EXISTS proactive_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT    NOT NULL,
  sent_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_proactive_user ON proactive_log(user_id, type, sent_at DESC);

CREATE TABLE IF NOT EXISTS nutrition_logs (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date             TEXT    NOT NULL,
  meal_description TEXT    NOT NULL,
  calories         REAL,
  protein_g        REAL,
  carbs_g          REAL,
  fat_g            REAL,
  created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_nutrition_user ON nutrition_logs(user_id, date DESC);

CREATE TABLE IF NOT EXISTS saved_programs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT    NOT NULL,
  program    TEXT    NOT NULL,
  is_active  INTEGER NOT NULL DEFAULT 0,
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS exercises_kb (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  exercise_id TEXT    UNIQUE NOT NULL,
  name        TEXT    NOT NULL,
  category    TEXT,
  equipment   TEXT,
  muscles     TEXT,
  level       TEXT,
  chunk_text  TEXT    NOT NULL,
  embedding   BLOB    NOT NULL,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);
