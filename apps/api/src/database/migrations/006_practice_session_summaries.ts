import type { SqliteDatabase } from "../connection.js";
import type { Migration } from "./index.js";

/**
 * Forward-only Milestone 04B.3B migration:
 * Adds the optional 1:1 `practice_session_summaries` table for learner-confirmed
 * structured post-session reflections while leaving legacy `practice_sessions.summary_notes`
 * untouched and creating no backfilled summary rows.
 */
export const practiceSessionSummariesMigration: Migration = {
  version: 6,
  name: "006_practice_session_summaries",
  up(db: SqliteDatabase) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS practice_session_summaries (
        session_id TEXT PRIMARY KEY REFERENCES practice_sessions(id) ON DELETE CASCADE,
        summary TEXT NOT NULL CHECK (
          length(trim(summary, ' ' || char(9) || char(10) || char(13))) > 0
        ),
        strengths TEXT NOT NULL DEFAULT '',
        corrections TEXT NOT NULL DEFAULT '',
        next_session_focus TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  },
};
