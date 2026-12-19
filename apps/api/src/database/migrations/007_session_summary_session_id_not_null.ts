import type { SqliteDatabase } from "../connection.js";
import type { Migration } from "./index.js";

/**
 * Forward-only post-audit integrity migration:
 * Rebuilds `practice_session_summaries` so `session_id` is explicitly declared
 * `TEXT NOT NULL PRIMARY KEY REFERENCES practice_sessions(id) ON DELETE CASCADE`,
 * preventing SQLite rowid-table NULL primary keys while preserving all existing
 * valid summary rows, CHECK constraints, and defaults.
 *
 * Fails cleanly without modifying or deleting data if any legacy row has a
 * NULL `session_id`.
 */
export const sessionSummarySessionIdNotNullMigration: Migration = {
  version: 7,
  name: "007_session_summary_session_id_not_null",
  up(db: SqliteDatabase) {
    const nullRowCheck = db
      .prepare(
        "SELECT COUNT(*) AS count FROM practice_session_summaries WHERE session_id IS NULL",
      )
      .get() as { count: number };

    if (nullRowCheck.count > 0) {
      throw new Error(
        `Migration 007_session_summary_session_id_not_null aborted: found ${nullRowCheck.count} row(s) in practice_session_summaries with NULL session_id. Inspect and resolve invalid summary rows before migrating.`,
      );
    }

    db.exec(`
      CREATE TABLE practice_session_summaries_new (
        session_id TEXT NOT NULL PRIMARY KEY REFERENCES practice_sessions(id) ON DELETE CASCADE,
        summary TEXT NOT NULL CHECK (
          length(trim(summary, ' ' || char(9) || char(10) || char(13))) > 0
        ),
        strengths TEXT NOT NULL DEFAULT '',
        corrections TEXT NOT NULL DEFAULT '',
        next_session_focus TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      INSERT INTO practice_session_summaries_new (
        session_id,
        summary,
        strengths,
        corrections,
        next_session_focus,
        created_at,
        updated_at
      )
      SELECT
        session_id,
        summary,
        strengths,
        corrections,
        next_session_focus,
        created_at,
        updated_at
      FROM practice_session_summaries;

      DROP TABLE practice_session_summaries;
      ALTER TABLE practice_session_summaries_new RENAME TO practice_session_summaries;
    `);
  },
};
