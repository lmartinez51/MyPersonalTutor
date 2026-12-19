import type { SqliteDatabase } from "../connection.js";
import type { Migration } from "./index.js";

/**
 * Forward-only Milestone 04B.3A migration:
 * Adds server-tracked session liveness (`last_activity_at`) and terminal reason
 * (`end_reason`) to `practice_sessions`, backfills `last_activity_at` from
 * `updated_at` (falling back to `started_at`), leaves historical `end_reason`
 * values null, and indexes active sessions for stale-session recovery sweeps.
 */
export const sessionLifecycleRecoveryMigration: Migration = {
  version: 5,
  name: "005_session_lifecycle_recovery",
  up(db: SqliteDatabase) {
    db.exec(`
      ALTER TABLE practice_sessions
        ADD COLUMN last_activity_at TEXT;

      ALTER TABLE practice_sessions
        ADD COLUMN end_reason TEXT
        CHECK (
          end_reason IS NULL
          OR end_reason IN (
            'normal_completion',
            'unexpected_disconnect',
            'stale_recovery'
          )
        );

      UPDATE practice_sessions
      SET last_activity_at = COALESCE(NULLIF(updated_at, ''), started_at)
      WHERE last_activity_at IS NULL;

      CREATE INDEX IF NOT EXISTS idx_practice_sessions_active_last_activity
        ON practice_sessions (last_activity_at ASC, id ASC)
        WHERE status = 'active';
    `);
  },
};
