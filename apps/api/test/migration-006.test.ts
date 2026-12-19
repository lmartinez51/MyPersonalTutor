import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { closeDatabase, openDatabase } from "../src/database/connection.js";
import { initialSchemaMigration } from "../src/database/migrations/001_initial_schema.js";
import { independentLearningPathsMigration } from "../src/database/migrations/002_independent_learning_paths.js";
import { vocabularyItemsMigration } from "../src/database/migrations/003_vocabulary_items.js";
import { vocabularySpacedRepetitionMigration } from "../src/database/migrations/004_vocabulary_spaced_repetition.js";
import { sessionLifecycleRecoveryMigration } from "../src/database/migrations/005_session_lifecycle_recovery.js";
import { practiceSessionSummariesMigration } from "../src/database/migrations/006_practice_session_summaries.js";
import {
  runMigrations,
  type Migration,
} from "../src/database/migrations/index.js";
import { LearnerProfileRepository } from "../src/database/repositories/learner-profile.repository.js";
import { LearningPathRepository } from "../src/database/repositories/learning-path.repository.js";
import { PracticeSessionRepository } from "../src/database/repositories/practice-session.repository.js";

const SCHEMA_005_MIGRATIONS = [
  initialSchemaMigration,
  independentLearningPathsMigration,
  vocabularyItemsMigration,
  vocabularySpacedRepetitionMigration,
  sessionLifecycleRecoveryMigration,
];

const SCHEMA_006_MIGRATIONS = [
  ...SCHEMA_005_MIGRATIONS,
  practiceSessionSummariesMigration,
];

function createTempDbPath(prefix: string): { root: string; dbPath: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, dbPath: join(root, "tutor.sqlite") };
}

test("migration 006 upgrades a schema-005 database cleanly, enforces schema constraints, and stays idempotent", () => {
  const { root, dbPath } = createTempDbPath("mpt-m006-empty-");
  try {
    const db = openDatabase(dbPath);
    const step005 = runMigrations(db, SCHEMA_005_MIGRATIONS);
    assert.deepEqual(step005.applied, [1, 2, 3, 4, 5]);

    const step006 = runMigrations(db, SCHEMA_006_MIGRATIONS);
    assert.deepEqual(step006.applied, [6]);
    assert.equal(step006.totalApplied, 6);

    const rerun = runMigrations(db, SCHEMA_006_MIGRATIONS);
    assert.deepEqual(rerun.applied, []);
    assert.equal(rerun.totalApplied, 6);

    const columns = db
      .prepare("PRAGMA table_info(practice_session_summaries)")
      .all() as Array<{
      name: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }>;

    assert.deepEqual(
      columns.map((col) => ({
        name: col.name,
        notnull: col.notnull,
        dflt_value: col.dflt_value,
        pk: col.pk,
      })),
      [
        { name: "session_id", notnull: 0, dflt_value: null, pk: 1 },
        { name: "summary", notnull: 1, dflt_value: null, pk: 0 },
        { name: "strengths", notnull: 1, dflt_value: "''", pk: 0 },
        { name: "corrections", notnull: 1, dflt_value: "''", pk: 0 },
        { name: "next_session_focus", notnull: 1, dflt_value: "''", pk: 0 },
        { name: "created_at", notnull: 1, dflt_value: null, pk: 0 },
        { name: "updated_at", notnull: 1, dflt_value: null, pk: 0 },
      ],
    );

    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.deepEqual(db.prepare("PRAGMA integrity_check").get(), {
      integrity_check: "ok",
    });

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("migration 006 preserves existing sessions and legacy summary_notes, invents no summary rows, enforces PK/CHECK, and cascades on session delete", () => {
  const { root, dbPath } = createTempDbPath("mpt-m006-seeded-");
  try {
    const db = openDatabase(dbPath);
    runMigrations(db, SCHEMA_005_MIGRATIONS);

    const learnersRepo = new LearnerProfileRepository(db);
    const pathsRepo = new LearningPathRepository(db);
    const sessionsRepo = new PracticeSessionRepository(db);

    const learner = learnersRepo.createWithInitialPaths({
      displayName: "Mateo",
      supportLanguage: "Spanish",
    });
    const englishPath = learner.learningPaths.find(
      (path) => path.targetLanguage === "English",
    )!;
    pathsRepo.updateForLearner(learner.id, englishPath.id, { cefrLevel: "B1" });

    const session = sessionsRepo.create({
      learnerId: learner.id,
      learningPathId: englishPath.id,
      topic: "Ordering coffee",
      status: "completed",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
      summaryNotes: "Legacy freeform note that must stay untouched.",
    });

    const migrated = runMigrations(db, SCHEMA_006_MIGRATIONS);
    assert.deepEqual(migrated.applied, [6]);

    // Existing session and legacy summary_notes remain intact
    const reloaded = sessionsRepo.findById(session.id);
    assert.ok(reloaded);
    assert.equal(
      reloaded.summaryNotes,
      "Legacy freeform note that must stay untouched.",
    );

    // No invented or backfilled summary rows
    const summaryCount = db
      .prepare("SELECT COUNT(*) AS total FROM practice_session_summaries")
      .get() as { total: number };
    assert.equal(summaryCount.total, 0);

    // CHECK constraint rejects empty or whitespace-only summary
    assert.throws(() => {
      db.prepare(
        `INSERT INTO practice_session_summaries (session_id, summary, created_at, updated_at)
         VALUES (?, '   \n\t  ', ?, ?)`,
      ).run(session.id, "2026-12-18T10:00:00.000Z", "2026-12-18T10:00:00.000Z");
    });

    // Foreign key rejects unknown session_id
    assert.throws(() => {
      db.prepare(
        `INSERT INTO practice_session_summaries (session_id, summary, created_at, updated_at)
         VALUES ('missing-session-id', 'Valid summary', ?, ?)`,
      ).run("2026-12-18T10:00:00.000Z", "2026-12-18T10:00:00.000Z");
    });

    // Insert valid summary using defaults for optional fields
    db.prepare(
      `INSERT INTO practice_session_summaries (session_id, summary, created_at, updated_at)
       VALUES (?, 'Practiced ordering politely.', ?, ?)`,
    ).run(session.id, "2026-12-18T10:00:00.000Z", "2026-12-18T10:00:00.000Z");

    // 1:1 PK uniqueness prevents a second summary for the same session
    assert.throws(() => {
      db.prepare(
        `INSERT INTO practice_session_summaries (session_id, summary, created_at, updated_at)
         VALUES (?, 'Duplicate summary row', ?, ?)`,
      ).run(session.id, "2026-12-18T10:05:00.000Z", "2026-12-18T10:05:00.000Z");
    });

    // Deleting the parent session cascades and deletes its summary
    const deleted = sessionsRepo.delete(session.id);
    assert.equal(deleted, true);

    const remainingSummaries = db
      .prepare("SELECT COUNT(*) AS total FROM practice_session_summaries")
      .get() as { total: number };
    assert.equal(remainingSummaries.total, 0);

    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.deepEqual(db.prepare("PRAGMA integrity_check").get(), {
      integrity_check: "ok",
    });

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("migration 006 rolls back atomically on failure leaving schema at version 5", () => {
  const { root, dbPath } = createTempDbPath("mpt-m006-rollback-");
  try {
    const db = openDatabase(dbPath);
    runMigrations(db, SCHEMA_005_MIGRATIONS);

    const failingMigration006: Migration = {
      version: practiceSessionSummariesMigration.version,
      name: practiceSessionSummariesMigration.name,
      up(database) {
        practiceSessionSummariesMigration.up(database);
        throw new Error("Simulated failure inside migration 006");
      },
    };

    assert.throws(
      () => runMigrations(db, [...SCHEMA_005_MIGRATIONS, failingMigration006]),
      /Simulated failure inside migration 006/,
    );

    const tableCheck = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'practice_session_summaries'",
      )
      .get();
    assert.equal(tableCheck, undefined);

    const versions = (
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version ASC")
        .all() as Array<{ version: number }>
    ).map((row) => row.version);
    assert.deepEqual(versions, [1, 2, 3, 4, 5]);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
