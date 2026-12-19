import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  closeDatabase,
  openDatabase,
  type SqliteDatabase,
} from "../src/database/connection.js";
import { initialSchemaMigration } from "../src/database/migrations/001_initial_schema.js";
import { independentLearningPathsMigration } from "../src/database/migrations/002_independent_learning_paths.js";
import { vocabularyItemsMigration } from "../src/database/migrations/003_vocabulary_items.js";
import { vocabularySpacedRepetitionMigration } from "../src/database/migrations/004_vocabulary_spaced_repetition.js";
import { sessionLifecycleRecoveryMigration } from "../src/database/migrations/005_session_lifecycle_recovery.js";
import {
  runMigrations,
  type Migration,
} from "../src/database/migrations/index.js";
import { LearnerProfileRepository } from "../src/database/repositories/learner-profile.repository.js";
import { LearningPathRepository } from "../src/database/repositories/learning-path.repository.js";

const SCHEMA_004_MIGRATIONS = [
  initialSchemaMigration,
  independentLearningPathsMigration,
  vocabularyItemsMigration,
  vocabularySpacedRepetitionMigration,
];

const SCHEMA_005_MIGRATIONS = [
  ...SCHEMA_004_MIGRATIONS,
  sessionLifecycleRecoveryMigration,
];

function createTempDbPath(prefix: string): { root: string; dbPath: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, dbPath: join(root, "tutor.sqlite") };
}

function getIndexes(
  db: SqliteDatabase,
): Array<{ name: string; sql: string | null }> {
  return db
    .prepare(
      `SELECT name, sql FROM sqlite_master
       WHERE type = 'index' AND name NOT LIKE 'sqlite_autoindex_%'
       ORDER BY name ASC`,
    )
    .all() as Array<{ name: string; sql: string | null }>;
}

test("migration 005 upgrades an empty schema-004 database cleanly, adds partial active-session index, and stays idempotent", () => {
  const { root, dbPath } = createTempDbPath("mpt-m005-empty-");
  try {
    const db = openDatabase(dbPath);
    const step004 = runMigrations(db, SCHEMA_004_MIGRATIONS);
    assert.deepEqual(step004.applied, [1, 2, 3, 4]);

    const step005 = runMigrations(db, SCHEMA_005_MIGRATIONS);
    assert.deepEqual(step005.applied, [5]);
    assert.equal(step005.totalApplied, 5);

    const rerun = runMigrations(db, SCHEMA_005_MIGRATIONS);
    assert.deepEqual(rerun.applied, []);
    assert.equal(rerun.totalApplied, 5);

    const columns = (
      db.prepare("PRAGMA table_info(practice_sessions)").all() as Array<{
        name: string;
      }>
    ).map((col) => col.name);
    assert.ok(columns.includes("last_activity_at"));
    assert.ok(columns.includes("end_reason"));

    const indexes = getIndexes(db);
    const activeIndex = indexes.find(
      (idx) => idx.name === "idx_practice_sessions_active_last_activity",
    );
    assert.ok(activeIndex);
    assert.match(activeIndex.sql ?? "", /WHERE status = 'active'/i);

    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.deepEqual(db.prepare("PRAGMA integrity_check").get(), {
      integrity_check: "ok",
    });

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("migration 005 backfills last_activity_at from updated_at (falling back to started_at) and leaves historical end_reason null", () => {
  const { root, dbPath } = createTempDbPath("mpt-m005-backfill-");
  try {
    const db = openDatabase(dbPath);
    runMigrations(db, SCHEMA_004_MIGRATIONS);

    const learnersRepo = new LearnerProfileRepository(db);
    const pathsRepo = new LearningPathRepository(db);
    const created = learnersRepo.createWithInitialPaths({
      displayName: "Mateo",
      supportLanguage: "Spanish",
    });
    const englishPath = created.learningPaths.find(
      (path) => path.targetLanguage === "English",
    )!;
    pathsRepo.updateForLearner(created.id, englishPath.id, { cefrLevel: "B1" });

    const insertSession = db.prepare(
      `INSERT INTO practice_sessions (
        id, learner_id, learning_path_id, topic, status,
        target_language, support_language, cefr_level, correction_mode,
        summary_notes, started_at, ended_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    // 1. Historical completed session where updated_at > started_at
    insertSession.run(
      "sess-completed",
      created.id,
      englishPath.id,
      "Ordering at a cafe",
      "completed",
      "English",
      "Spanish",
      "B1",
      "important-mistakes-only",
      "Good practice",
      "2026-12-01T10:00:00.000Z",
      "2026-12-01T10:15:00.000Z",
      "2026-12-01T10:00:00.000Z",
      "2026-12-01T10:16:00.000Z",
    );

    // 2. Historical cancelled session
    insertSession.run(
      "sess-cancelled",
      created.id,
      englishPath.id,
      "Travel check-in",
      "cancelled",
      "English",
      "Spanish",
      "B1",
      "important-mistakes-only",
      null,
      "2026-12-02T11:00:00.000Z",
      "2026-12-02T11:03:00.000Z",
      "2026-12-02T11:00:00.000Z",
      "2026-12-02T11:03:00.000Z",
    );

    // 3. Preexisting active session with empty updated_at -> falls back to started_at
    insertSession.run(
      "sess-active-fallback",
      created.id,
      englishPath.id,
      "Daily routine",
      "active",
      "English",
      "Spanish",
      "B1",
      "important-mistakes-only",
      null,
      "2026-12-03T12:00:00.000Z",
      null,
      "2026-12-03T12:00:00.000Z",
      "",
    );

    // Seed a linked vocabulary item to confirm provenance foreign keys remain intact
    db.prepare(
      `INSERT INTO vocabulary_items (
        id, learning_path_id, term, normalized_term, meaning,
        source_session_id, status, created_at, updated_at
      ) VALUES (?, ?, 'break the ice', 'break the ice', 'romper el hielo', ?, 'active', ?, ?)`,
    ).run(
      "vocab-1",
      englishPath.id,
      "sess-completed",
      "2026-12-01T10:15:00.000Z",
      "2026-12-01T10:15:00.000Z",
    );

    const migrated = runMigrations(db, SCHEMA_005_MIGRATIONS);
    assert.deepEqual(migrated.applied, [5]);

    const rows = db
      .prepare(
        `SELECT id, status, started_at, updated_at, last_activity_at, end_reason
         FROM practice_sessions
         ORDER BY id ASC`,
      )
      .all() as Array<{
      id: string;
      status: string;
      started_at: string;
      updated_at: string;
      last_activity_at: string;
      end_reason: string | null;
    }>;

    assert.equal(rows.length, 3);
    assert.deepEqual(rows, [
      {
        id: "sess-active-fallback",
        status: "active",
        started_at: "2026-12-03T12:00:00.000Z",
        updated_at: "",
        last_activity_at: "2026-12-03T12:00:00.000Z",
        end_reason: null,
      },
      {
        id: "sess-cancelled",
        status: "cancelled",
        started_at: "2026-12-02T11:00:00.000Z",
        updated_at: "2026-12-02T11:03:00.000Z",
        last_activity_at: "2026-12-02T11:03:00.000Z",
        end_reason: null,
      },
      {
        id: "sess-completed",
        status: "completed",
        started_at: "2026-12-01T10:00:00.000Z",
        updated_at: "2026-12-01T10:16:00.000Z",
        last_activity_at: "2026-12-01T10:16:00.000Z",
        end_reason: null,
      },
    ]);

    // end_reason CHECK constraint rejects unsupported values and allows valid values
    assert.throws(() => {
      db.prepare(
        "UPDATE practice_sessions SET end_reason = 'browser_closed' WHERE id = ?",
      ).run("sess-cancelled");
    });

    for (const validReason of [
      "normal_completion",
      "unexpected_disconnect",
      "stale_recovery",
      null,
    ]) {
      db.prepare(
        "UPDATE practice_sessions SET end_reason = ? WHERE id = ?",
      ).run(validReason, "sess-cancelled");
    }

    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.deepEqual(db.prepare("PRAGMA integrity_check").get(), {
      integrity_check: "ok",
    });

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("migration 005 rolls back atomically on failure leaving schema at version 4", () => {
  const { root, dbPath } = createTempDbPath("mpt-m005-rollback-");
  try {
    const db = openDatabase(dbPath);
    runMigrations(db, SCHEMA_004_MIGRATIONS);

    const failingMigration005: Migration = {
      version: sessionLifecycleRecoveryMigration.version,
      name: sessionLifecycleRecoveryMigration.name,
      up(database) {
        sessionLifecycleRecoveryMigration.up(database);
        throw new Error("Simulated failure inside migration 005");
      },
    };

    assert.throws(
      () => runMigrations(db, [...SCHEMA_004_MIGRATIONS, failingMigration005]),
      /Simulated failure inside migration 005/,
    );

    const columns = (
      db.prepare("PRAGMA table_info(practice_sessions)").all() as Array<{
        name: string;
      }>
    ).map((col) => col.name);
    assert.equal(columns.includes("last_activity_at"), false);
    assert.equal(columns.includes("end_reason"), false);

    const versions = (
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version ASC")
        .all() as Array<{ version: number }>
    ).map((row) => row.version);
    assert.deepEqual(versions, [1, 2, 3, 4]);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
