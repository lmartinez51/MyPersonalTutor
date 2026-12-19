import type { SqliteDatabase } from "../connection.js";
import type { Migration } from "./index.js";

/**
 * Forward-only Milestone 04B.3C migration:
 * Adds path-scoped `learning_observations` and `learning_observation_evidence`
 * tables with database-enforced kind/status rules, non-empty text constraints,
 * and composite foreign keys ensuring evidence only links observations and
 * practice sessions belonging to the same learning path.
 *
 * Does not alter existing tables or backfill any observations.
 */
export const learningObservationsMigration: Migration = {
  version: 8,
  name: "008_learning_observations",
  up(db: SqliteDatabase) {
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_practice_sessions_id_path_unique
        ON practice_sessions(id, learning_path_id);

      CREATE TABLE IF NOT EXISTS learning_observations (
        id TEXT NOT NULL PRIMARY KEY,
        learning_path_id TEXT NOT NULL REFERENCES learning_paths(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (
          kind IN ('recurring_error', 'demonstrated_strength', 'learning_strategy')
        ),
        title TEXT NOT NULL CHECK (
          length(trim(title, ' ' || char(9) || char(10) || char(13))) > 0
        ),
        description TEXT NOT NULL CHECK (
          length(trim(description, ' ' || char(9) || char(10) || char(13))) > 0
        ),
        status TEXT NOT NULL DEFAULT 'active' CHECK (
          status IN ('active', 'resolved', 'archived')
        ),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (status != 'resolved' OR kind = 'recurring_error')
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_learning_observations_id_path_unique
        ON learning_observations(id, learning_path_id);

      CREATE INDEX IF NOT EXISTS idx_learning_observations_path_status_kind_updated
        ON learning_observations(learning_path_id, status, kind, updated_at DESC, id ASC);

      CREATE INDEX IF NOT EXISTS idx_learning_observations_path_updated
        ON learning_observations(learning_path_id, updated_at DESC, id ASC);

      CREATE TABLE IF NOT EXISTS learning_observation_evidence (
        observation_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        learning_path_id TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        observed_at TEXT NOT NULL,
        PRIMARY KEY (observation_id, session_id),
        FOREIGN KEY (observation_id, learning_path_id)
          REFERENCES learning_observations(id, learning_path_id)
          ON DELETE CASCADE,
        FOREIGN KEY (session_id, learning_path_id)
          REFERENCES practice_sessions(id, learning_path_id)
          ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_learning_observation_evidence_obs_observed
        ON learning_observation_evidence(observation_id, observed_at DESC, session_id ASC);

      CREATE INDEX IF NOT EXISTS idx_learning_observation_evidence_session
        ON learning_observation_evidence(session_id, observation_id);
    `);
  },
};
