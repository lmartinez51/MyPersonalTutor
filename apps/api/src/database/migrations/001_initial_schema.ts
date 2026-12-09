import type { SqliteDatabase } from "../connection.js";

export const initialSchemaMigration = {
  version: 1,
  name: "001_initial_schema",
  up(db: SqliteDatabase): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS learner_profiles (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        target_language TEXT NOT NULL,
        support_language TEXT NOT NULL,
        cefr_level TEXT NOT NULL CHECK (cefr_level IN ('A1', 'A2', 'B1', 'B2', 'C1')),
        correction_mode TEXT NOT NULL CHECK (
          correction_mode IN ('after-every-reply', 'important-mistakes-only', 'end-of-session')
        ),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS practice_sessions (
        id TEXT PRIMARY KEY,
        learner_id TEXT NOT NULL REFERENCES learner_profiles(id) ON DELETE CASCADE,
        topic TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('planned', 'active', 'completed', 'cancelled')),
        target_language TEXT NOT NULL,
        support_language TEXT NOT NULL,
        cefr_level TEXT NOT NULL CHECK (cefr_level IN ('A1', 'A2', 'B1', 'B2', 'C1')),
        correction_mode TEXT NOT NULL CHECK (
          correction_mode IN ('after-every-reply', 'important-mistakes-only', 'end-of-session')
        ),
        summary_notes TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_practice_sessions_learner_created
        ON practice_sessions(learner_id, created_at DESC);
    `);
  },
};
