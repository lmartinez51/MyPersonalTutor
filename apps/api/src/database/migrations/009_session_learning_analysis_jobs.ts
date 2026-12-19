import type { SqliteDatabase } from "../connection.js";
import type { Migration } from "./index.js";

/**
 * Forward-only Milestone 04B.3C migration:
 * Adds durable `session_learning_analysis_jobs` queue for asynchronous
 * post-session AI learning analysis with temporary transcript retention
 * bounded by job completion/failure and a 24-hour maximum TTL.
 *
 * Added as migration 009 rather than modifying 008 in place because local
 * databases may already have recorded migration 008.
 */
export const sessionLearningAnalysisJobsMigration: Migration = {
  version: 9,
  name: "009_session_learning_analysis_jobs",
  up(db: SqliteDatabase) {
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_practice_sessions_id_path_unique
        ON practice_sessions(id, learning_path_id);

      CREATE TABLE IF NOT EXISTS session_learning_analysis_jobs (
        session_id TEXT NOT NULL PRIMARY KEY,
        learning_path_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('queued', 'processing', 'completed', 'failed', 'skipped')
        ),
        transcript_payload TEXT,
        attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
        next_retry_at TEXT,
        lease_expires_at TEXT,
        expires_at TEXT NOT NULL,
        completed_at TEXT,
        error_code TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (session_id, learning_path_id)
          REFERENCES practice_sessions(id, learning_path_id)
          ON DELETE CASCADE,
        CHECK (
          status IN ('queued', 'processing')
          OR transcript_payload IS NULL
        )
      );

      CREATE INDEX IF NOT EXISTS idx_session_analysis_jobs_pending
        ON session_learning_analysis_jobs(status, next_retry_at, created_at, session_id);

      CREATE INDEX IF NOT EXISTS idx_session_analysis_jobs_lease
        ON session_learning_analysis_jobs(status, lease_expires_at);

      CREATE INDEX IF NOT EXISTS idx_session_analysis_jobs_expires
        ON session_learning_analysis_jobs(expires_at)
        WHERE transcript_payload IS NOT NULL;
    `);
  },
};
