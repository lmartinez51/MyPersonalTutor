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
import { sessionSummarySessionIdNotNullMigration } from "../src/database/migrations/007_session_summary_session_id_not_null.js";
import {
  runMigrations,
  type Migration,
} from "../src/database/migrations/index.js";
import { LearnerProfileRepository } from "../src/database/repositories/learner-profile.repository.js";
import { LearningPathRepository } from "../src/database/repositories/learning-path.repository.js";
import { PracticeSessionRepository } from "../src/database/repositories/practice-session.repository.js";

const SCHEMA_006_MIGRATIONS = [
  initialSchemaMigration,
  independentLearningPathsMigration,
  vocabularyItemsMigration,
  vocabularySpacedRepetitionMigration,
  sessionLifecycleRecoveryMigration,
  practiceSessionSummariesMigration,
];

const SCHEMA_007_MIGRATIONS = [
  ...SCHEMA_006_MIGRATIONS,
  sessionSummarySessionIdNotNullMigration,
];

function createTempDbPath(prefix: string): { root: string; dbPath: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, dbPath: join(root, "tutor.sqlite") };
}

test("migration 007 upgrades a schema-006 database, preserves valid summaries verbatim, enforces NOT NULL/PK/FK/CHECK/cascade, and stays idempotent", () => {
  const { root, dbPath } = createTempDbPath("mpt-m007-upgrade-");
  try {
    const db = openDatabase(dbPath);
    const step006 = runMigrations(db, SCHEMA_006_MIGRATIONS);
    assert.deepEqual(step006.applied, [1, 2, 3, 4, 5, 6]);

    // Confirm historical migration 006 left session_id nullable (notnull = 0)
    const beforeCols = db
      .prepare("PRAGMA table_info(practice_session_summaries)")
      .all() as Array<{ name: string; notnull: number; pk: number }>;
    assert.equal(
      beforeCols.find((col) => col.name === "session_id")?.notnull,
      0,
    );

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

    const session1 = sessionsRepo.create({
      learnerId: learner.id,
      learningPathId: englishPath.id,
      topic: "Ordering coffee",
      status: "completed",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });

    const session2 = sessionsRepo.create({
      learnerId: learner.id,
      learningPathId: englishPath.id,
      topic: "Airport check-in",
      status: "cancelled",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });

    // Seed two valid summary rows under schema 006
    db.prepare(
      `INSERT INTO practice_session_summaries (
        session_id, summary, strengths, corrections, next_session_focus,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      session1.id,
      "Practiced polite requests.\nReviewed sizing vocabulary.",
      "Clear pacing and pronunciation.",
      "Confused 'much' and 'many'.",
      "Practice countable vs uncountable nouns.",
      "2026-12-18T10:25:00.000Z",
      "2026-12-18T10:40:00.000Z",
    );

    db.prepare(
      `INSERT INTO practice_session_summaries (
        session_id, summary, created_at, updated_at
      ) VALUES (?, ?, ?, ?)`,
    ).run(
      session2.id,
      "Short warmup before disconnect.",
      "2026-12-18T11:05:00.000Z",
      "2026-12-18T11:05:00.000Z",
    );

    // Upgrade from 006 through 007
    const step007 = runMigrations(db, SCHEMA_007_MIGRATIONS);
    assert.deepEqual(step007.applied, [7]);
    assert.equal(step007.totalApplied, 7);

    // Idempotent re-run applies nothing
    const rerun = runMigrations(db, SCHEMA_007_MIGRATIONS);
    assert.deepEqual(rerun.applied, []);
    assert.equal(rerun.totalApplied, 7);

    // Verify PRAGMA table_info reports notnull = 1 and pk = 1 for session_id
    const afterCols = db
      .prepare("PRAGMA table_info(practice_session_summaries)")
      .all() as Array<{
      name: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }>;

    assert.deepEqual(
      afterCols.map((col) => ({
        name: col.name,
        notnull: col.notnull,
        dflt_value: col.dflt_value,
        pk: col.pk,
      })),
      [
        { name: "session_id", notnull: 1, dflt_value: null, pk: 1 },
        { name: "summary", notnull: 1, dflt_value: null, pk: 0 },
        { name: "strengths", notnull: 1, dflt_value: "''", pk: 0 },
        { name: "corrections", notnull: 1, dflt_value: "''", pk: 0 },
        { name: "next_session_focus", notnull: 1, dflt_value: "''", pk: 0 },
        { name: "created_at", notnull: 1, dflt_value: null, pk: 0 },
        { name: "updated_at", notnull: 1, dflt_value: null, pk: 0 },
      ],
    );

    // Existing valid summary rows survive with every field and timestamp unchanged
    const preservedRows = db
      .prepare(
        `SELECT session_id, summary, strengths, corrections, next_session_focus,
                created_at, updated_at
         FROM practice_session_summaries
         ORDER BY created_at ASC`,
      )
      .all();

    assert.deepEqual(preservedRows, [
      {
        session_id: session1.id,
        summary: "Practiced polite requests.\nReviewed sizing vocabulary.",
        strengths: "Clear pacing and pronunciation.",
        corrections: "Confused 'much' and 'many'.",
        next_session_focus: "Practice countable vs uncountable nouns.",
        created_at: "2026-12-18T10:25:00.000Z",
        updated_at: "2026-12-18T10:40:00.000Z",
      },
      {
        session_id: session2.id,
        summary: "Short warmup before disconnect.",
        strengths: "",
        corrections: "",
        next_session_focus: "",
        created_at: "2026-12-18T11:05:00.000Z",
        updated_at: "2026-12-18T11:05:00.000Z",
      },
    ]);

    // Explicit NULL session_id insert is rejected
    assert.throws(() => {
      db.prepare(
        `INSERT INTO practice_session_summaries (session_id, summary, created_at, updated_at)
         VALUES (NULL, 'Orphan summary', ?, ?)`,
      ).run("2026-12-18T12:00:00.000Z", "2026-12-18T12:00:00.000Z");
    });

    // Unknown non-null session_id remains rejected by FK
    assert.throws(() => {
      db.prepare(
        `INSERT INTO practice_session_summaries (session_id, summary, created_at, updated_at)
         VALUES ('nonexistent-session-id', 'Valid summary', ?, ?)`,
      ).run("2026-12-18T12:00:00.000Z", "2026-12-18T12:00:00.000Z");
    });

    // One-summary-per-session primary-key uniqueness remains enforced
    assert.throws(() => {
      db.prepare(
        `INSERT INTO practice_session_summaries (session_id, summary, created_at, updated_at)
         VALUES (?, 'Duplicate summary', ?, ?)`,
      ).run(session1.id, "2026-12-18T12:00:00.000Z", "2026-12-18T12:00:00.000Z");
    });

    // Whitespace-only summary CHECK constraint remains enforced
    assert.throws(() => {
      db.prepare(
        `UPDATE practice_session_summaries SET summary = '  \n\t ' WHERE session_id = ?`,
      ).run(session1.id);
    });

    // Deleting parent session cascades to its summary without affecting other summaries
    assert.equal(sessionsRepo.delete(session1.id), true);
    const remainingIds = (
      db
        .prepare("SELECT session_id FROM practice_session_summaries")
        .all() as Array<{ session_id: string }>
    ).map((row) => row.session_id);
    assert.deepEqual(remainingIds, [session2.id]);

    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.deepEqual(db.prepare("PRAGMA integrity_check").get(), {
      integrity_check: "ok",
    });

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("migration 007 fails cleanly without deleting or modifying legacy NULL session_id rows", () => {
  const { root, dbPath } = createTempDbPath("mpt-m007-null-row-");
  try {
    const db = openDatabase(dbPath);
    runMigrations(db, SCHEMA_006_MIGRATIONS);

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

    const validSession = sessionsRepo.create({
      learnerId: learner.id,
      learningPathId: englishPath.id,
      topic: "Daily routine",
      status: "completed",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });

    // Insert one valid row and one legacy NULL session_id row (permitted by schema 006)
    db.prepare(
      `INSERT INTO practice_session_summaries (session_id, summary, created_at, updated_at)
       VALUES (?, 'Valid summary', ?, ?)`,
    ).run(
      validSession.id,
      "2026-12-18T10:00:00.000Z",
      "2026-12-18T10:00:00.000Z",
    );

    db.prepare(
      `INSERT INTO practice_session_summaries (session_id, summary, created_at, updated_at)
       VALUES (NULL, 'Legacy invalid null-key row', ?, ?)`,
    ).run("2026-12-18T10:05:00.000Z", "2026-12-18T10:05:00.000Z");

    const rowsBefore = db
      .prepare(
        `SELECT session_id, summary, strengths, corrections, next_session_focus,
                created_at, updated_at
         FROM practice_session_summaries
         ORDER BY created_at ASC`,
      )
      .all();
    assert.equal(rowsBefore.length, 2);

    // Migration 007 must abort with a clear error
    assert.throws(
      () => runMigrations(db, SCHEMA_007_MIGRATIONS),
      /NULL session_id/i,
    );

    // Neither the NULL row nor the valid row was deleted or modified
    const rowsAfter = db
      .prepare(
        `SELECT session_id, summary, strengths, corrections, next_session_focus,
                created_at, updated_at
         FROM practice_session_summaries
         ORDER BY created_at ASC`,
      )
      .all();
    assert.deepEqual(rowsAfter, rowsBefore);

    // Schema stays at version 6 and no temporary table remains
    const versions = (
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version ASC")
        .all() as Array<{ version: number }>
    ).map((row) => row.version);
    assert.deepEqual(versions, [1, 2, 3, 4, 5, 6]);

    const tempTable = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'practice_session_summaries_new'",
      )
      .get();
    assert.equal(tempTable, undefined);

    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.deepEqual(db.prepare("PRAGMA integrity_check").get(), {
      integrity_check: "ok",
    });

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("migration 007 rolls back atomically on simulated failure leaving schema at version 6", () => {
  const { root, dbPath } = createTempDbPath("mpt-m007-rollback-");
  try {
    const db = openDatabase(dbPath);
    runMigrations(db, SCHEMA_006_MIGRATIONS);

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
      topic: "Ordering lunch",
      status: "completed",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });

    db.prepare(
      `INSERT INTO practice_session_summaries (session_id, summary, created_at, updated_at)
       VALUES (?, 'Preserved on rollback', ?, ?)`,
    ).run(session.id, "2026-12-18T10:00:00.000Z", "2026-12-18T10:00:00.000Z");

    const failingMigration007: Migration = {
      version: sessionSummarySessionIdNotNullMigration.version,
      name: sessionSummarySessionIdNotNullMigration.name,
      up(database) {
        sessionSummarySessionIdNotNullMigration.up(database);
        throw new Error("Simulated failure inside migration 007");
      },
    };

    assert.throws(
      () => runMigrations(db, [...SCHEMA_006_MIGRATIONS, failingMigration007]),
      /Simulated failure inside migration 007/,
    );

    // Schema rolled back to version 6 (session_id notnull = 0) and data intact
    const cols = db
      .prepare("PRAGMA table_info(practice_session_summaries)")
      .all() as Array<{ name: string; notnull: number }>;
    assert.equal(cols.find((col) => col.name === "session_id")?.notnull, 0);

    const tempTable = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'practice_session_summaries_new'",
      )
      .get();
    assert.equal(tempTable, undefined);

    const preserved = db
      .prepare("SELECT session_id, summary FROM practice_session_summaries")
      .all();
    assert.deepEqual(preserved, [
      { session_id: session.id, summary: "Preserved on rollback" },
    ]);

    const versions = (
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version ASC")
        .all() as Array<{ version: number }>
    ).map((row) => row.version);
    assert.deepEqual(versions, [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.deepEqual(db.prepare("PRAGMA integrity_check").get(), {
      integrity_check: "ok",
    });

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
