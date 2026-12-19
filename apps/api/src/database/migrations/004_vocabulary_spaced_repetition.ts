import type { SqliteDatabase } from "../connection.js";
import type { Migration } from "./index.js";

/**
 * Migration 004 — Vocabulary Spaced Repetition.
 *
 * Adds per-item spaced-repetition state (`vocabulary_review_states`), backfills
 * every preexisting vocabulary entry with an immediately due `new` state, and
 * adds append-only review history (`vocabulary_review_events`).
 */
export const vocabularySpacedRepetitionMigration: Migration = {
  version: 4,
  name: "004_vocabulary_spaced_repetition",
  up(db: SqliteDatabase): void {
    db.exec(`
      CREATE TABLE vocabulary_review_states (
        vocabulary_item_id TEXT PRIMARY KEY
          REFERENCES vocabulary_items(id) ON DELETE CASCADE,
        card_state TEXT NOT NULL
          CHECK (card_state IN ('new', 'learning', 'review', 'relearning')),
        ease_factor REAL NOT NULL DEFAULT 2.5
          CHECK (ease_factor >= 1.3 AND ease_factor <= 2.8),
        interval_days INTEGER NOT NULL DEFAULT 0
          CHECK (interval_days >= 0 AND interval_days <= 365),
        repetitions INTEGER NOT NULL DEFAULT 0
          CHECK (repetitions >= 0),
        lapses INTEGER NOT NULL DEFAULT 0
          CHECK (lapses >= 0),
        due_at TEXT NOT NULL CHECK (length(trim(due_at)) > 0),
        last_reviewed_at TEXT NULL,
        updated_at TEXT NOT NULL CHECK (length(trim(updated_at)) > 0)
      );

      CREATE INDEX idx_vocabulary_review_states_due_item
        ON vocabulary_review_states (due_at ASC, vocabulary_item_id ASC);

      INSERT INTO vocabulary_review_states (
        vocabulary_item_id,
        card_state,
        ease_factor,
        interval_days,
        repetitions,
        lapses,
        due_at,
        last_reviewed_at,
        updated_at
      )
      SELECT
        id,
        'new',
        2.5,
        0,
        0,
        0,
        created_at,
        NULL,
        created_at
      FROM vocabulary_items;

      CREATE TABLE vocabulary_review_events (
        id TEXT PRIMARY KEY,
        vocabulary_item_id TEXT NOT NULL
          REFERENCES vocabulary_items(id) ON DELETE CASCADE,
        rating TEXT NOT NULL
          CHECK (rating IN ('again', 'hard', 'good', 'easy')),
        reviewed_at TEXT NOT NULL CHECK (length(trim(reviewed_at)) > 0),
        due_at_before TEXT NOT NULL CHECK (length(trim(due_at_before)) > 0),
        due_at_after TEXT NOT NULL CHECK (length(trim(due_at_after)) > 0),
        card_state_before TEXT NOT NULL
          CHECK (card_state_before IN ('new', 'learning', 'review', 'relearning')),
        card_state_after TEXT NOT NULL
          CHECK (card_state_after IN ('new', 'learning', 'review', 'relearning')),
        interval_days_before INTEGER NOT NULL
          CHECK (interval_days_before >= 0 AND interval_days_before <= 365),
        interval_days_after INTEGER NOT NULL
          CHECK (interval_days_after >= 0 AND interval_days_after <= 365),
        ease_factor_before REAL NOT NULL
          CHECK (ease_factor_before >= 1.3 AND ease_factor_before <= 2.8),
        ease_factor_after REAL NOT NULL
          CHECK (ease_factor_after >= 1.3 AND ease_factor_after <= 2.8),
        repetitions_before INTEGER NOT NULL CHECK (repetitions_before >= 0),
        repetitions_after INTEGER NOT NULL CHECK (repetitions_after >= 0),
        lapses_before INTEGER NOT NULL CHECK (lapses_before >= 0),
        lapses_after INTEGER NOT NULL CHECK (lapses_after >= 0)
      );

      CREATE INDEX idx_vocabulary_review_events_item_reviewed
        ON vocabulary_review_events (vocabulary_item_id, reviewed_at DESC, id DESC);

      CREATE TRIGGER trg_vocabulary_review_events_no_update
      BEFORE UPDATE ON vocabulary_review_events
      BEGIN
        SELECT RAISE(ABORT, 'vocabulary_review_events rows are immutable');
      END;
    `);
  },
};
