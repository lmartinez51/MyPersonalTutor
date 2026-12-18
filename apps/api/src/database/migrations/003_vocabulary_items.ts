import type { SqliteDatabase } from "../connection.js";

/**
 * Forward-only migration introducing path-scoped `vocabulary_items` with
 * normalized duplicate prevention (across active and archived entries) and
 * same-path session provenance integrity via a composite foreign key.
 */
export const vocabularyItemsMigration = {
  version: 3,
  name: "003_vocabulary_items",
  up(db: SqliteDatabase): void {
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_practice_sessions_id_path_unique
        ON practice_sessions(id, learning_path_id);

      CREATE TABLE IF NOT EXISTS vocabulary_items (
        id TEXT PRIMARY KEY,
        learning_path_id TEXT NOT NULL REFERENCES learning_paths(id) ON DELETE CASCADE,
        term TEXT NOT NULL CHECK (length(trim(term)) > 0),
        normalized_term TEXT NOT NULL CHECK (length(normalized_term) > 0),
        meaning TEXT NOT NULL CHECK (length(trim(meaning)) > 0),
        part_of_speech TEXT CHECK (
          part_of_speech IS NULL OR part_of_speech IN (
            'noun',
            'verb',
            'adjective',
            'adverb',
            'pronoun',
            'determiner',
            'preposition',
            'conjunction',
            'interjection',
            'phrase',
            'other'
          )
        ),
        example_sentence TEXT,
        example_translation TEXT,
        notes TEXT,
        source_session_id TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (source_session_id, learning_path_id)
          REFERENCES practice_sessions(id, learning_path_id)
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_vocabulary_items_path_normalized_unique
        ON vocabulary_items(learning_path_id, normalized_term);

      CREATE INDEX IF NOT EXISTS idx_vocabulary_items_path_status_term
        ON vocabulary_items(learning_path_id, status, normalized_term ASC, id ASC);

      CREATE INDEX IF NOT EXISTS idx_vocabulary_items_source_session
        ON vocabulary_items(source_session_id)
        WHERE source_session_id IS NOT NULL;
    `);
  },
};
