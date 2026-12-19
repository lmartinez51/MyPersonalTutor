import type { SqliteDatabase } from "../connection.js";
import { initialSchemaMigration } from "./001_initial_schema.js";
import { independentLearningPathsMigration } from "./002_independent_learning_paths.js";
import { vocabularyItemsMigration } from "./003_vocabulary_items.js";
import { vocabularySpacedRepetitionMigration } from "./004_vocabulary_spaced_repetition.js";
import { sessionLifecycleRecoveryMigration } from "./005_session_lifecycle_recovery.js";
import { practiceSessionSummariesMigration } from "./006_practice_session_summaries.js";
import { sessionSummarySessionIdNotNullMigration } from "./007_session_summary_session_id_not_null.js";
import { learningObservationsMigration } from "./008_learning_observations.js";
import { sessionLearningAnalysisJobsMigration } from "./009_session_learning_analysis_jobs.js";

export interface Migration {
  version: number;
  name: string;
  up(db: SqliteDatabase): void;
}

export interface MigrationResult {
  applied: number[];
  totalApplied: number;
}

export const MIGRATIONS: readonly Migration[] = [
  initialSchemaMigration,
  independentLearningPathsMigration,
  vocabularyItemsMigration,
  vocabularySpacedRepetitionMigration,
  sessionLifecycleRecoveryMigration,
  practiceSessionSummariesMigration,
  sessionSummarySessionIdNotNullMigration,
  learningObservationsMigration,
  sessionLearningAnalysisJobsMigration,
];

/** Apply any pending SQLite migrations transactionally in ascending version order. */
export function runMigrations(
  db: SqliteDatabase,
  migrations: readonly Migration[] = MIGRATIONS,
): MigrationResult {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const rows = db
    .prepare("SELECT version FROM schema_migrations ORDER BY version ASC")
    .all() as Array<{ version: number }>;
  const appliedSet = new Set(rows.map((row) => row.version));

  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  const newlyApplied: number[] = [];

  const insertMigration = db.prepare(
    "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
  );

  for (const migration of sorted) {
    if (appliedSet.has(migration.version)) {
      continue;
    }

    const applyOne = db.transaction(() => {
      migration.up(db);
      insertMigration.run(
        migration.version,
        migration.name,
        new Date().toISOString(),
      );
    });

    applyOne();
    newlyApplied.push(migration.version);
    appliedSet.add(migration.version);
  }

  return {
    applied: newlyApplied,
    totalApplied: appliedSet.size,
  };
}
