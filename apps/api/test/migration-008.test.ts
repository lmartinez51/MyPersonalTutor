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
import { learningObservationsMigration } from "../src/database/migrations/008_learning_observations.js";
import {
  runMigrations,
  type Migration,
} from "../src/database/migrations/index.js";
import { LearnerProfileRepository } from "../src/database/repositories/learner-profile.repository.js";
import { LearningPathRepository } from "../src/database/repositories/learning-path.repository.js";
import { PracticeSessionRepository } from "../src/database/repositories/practice-session.repository.js";

const SCHEMA_007_MIGRATIONS = [
  initialSchemaMigration,
  independentLearningPathsMigration,
  vocabularyItemsMigration,
  vocabularySpacedRepetitionMigration,
  sessionLifecycleRecoveryMigration,
  practiceSessionSummariesMigration,
  sessionSummarySessionIdNotNullMigration,
];

const SCHEMA_008_MIGRATIONS = [
  ...SCHEMA_007_MIGRATIONS,
  learningObservationsMigration,
];

function createTempDbPath(prefix: string): { root: string; dbPath: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, dbPath: join(root, "tutor.sqlite") };
}

test("migration 008 upgrades a schema-007 database, creates observation and evidence tables without altering existing rows, and enforces all constraints and cascades", () => {
  const { root, dbPath } = createTempDbPath("mpt-m008-upgrade-");
  try {
    const db = openDatabase(dbPath);
    const step007 = runMigrations(db, SCHEMA_007_MIGRATIONS);
    assert.deepEqual(step007.applied, [1, 2, 3, 4, 5, 6, 7]);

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
    const portuguesePath = learner.learningPaths.find(
      (path) => path.targetLanguage === "Portuguese",
    )!;
    pathsRepo.updateForLearner(learner.id, englishPath.id, { cefrLevel: "B1" });
    pathsRepo.updateForLearner(learner.id, portuguesePath.id, {
      cefrLevel: "A2",
    });

    const englishSession1 = sessionsRepo.create({
      learnerId: learner.id,
      learningPathId: englishPath.id,
      topic: "Ordering coffee",
      status: "completed",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });
    const englishSession2 = sessionsRepo.create({
      learnerId: learner.id,
      learningPathId: englishPath.id,
      topic: "Hotel check-in",
      status: "cancelled",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });
    const portugueseSession = sessionsRepo.create({
      learnerId: learner.id,
      learningPathId: portuguesePath.id,
      topic: "Padaria",
      status: "completed",
      targetLanguage: "Portuguese",
      supportLanguage: "Spanish",
      cefrLevel: "A2",
      correctionMode: "important-mistakes-only",
    });

    const preSessions = db
      .prepare("SELECT * FROM practice_sessions ORDER BY id ASC")
      .all();

    // Apply migration 008
    const step008 = runMigrations(db, SCHEMA_008_MIGRATIONS);
    assert.deepEqual(step008.applied, [8]);
    assert.equal(step008.totalApplied, 8);

    // Idempotent re-run applies nothing
    const rerun = runMigrations(db, SCHEMA_008_MIGRATIONS);
    assert.deepEqual(rerun.applied, []);
    assert.equal(rerun.totalApplied, 8);

    // Existing rows are untouched and no observations were backfilled
    assert.deepEqual(
      db.prepare("SELECT * FROM practice_sessions ORDER BY id ASC").all(),
      preSessions,
    );
    assert.equal(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM learning_observations")
          .get() as { count: number }
      ).count,
      0,
    );
    assert.equal(
      (
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM learning_observation_evidence",
          )
          .get() as { count: number }
      ).count,
      0,
    );

    // Verify table schemas and NOT NULL / PK definitions
    const obsCols = db
      .prepare("PRAGMA table_info(learning_observations)")
      .all() as Array<{
      name: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }>;
    assert.deepEqual(
      obsCols.map((col) => ({
        name: col.name,
        notnull: col.notnull,
        dflt_value: col.dflt_value,
        pk: col.pk,
      })),
      [
        { name: "id", notnull: 1, dflt_value: null, pk: 1 },
        { name: "learning_path_id", notnull: 1, dflt_value: null, pk: 0 },
        { name: "kind", notnull: 1, dflt_value: null, pk: 0 },
        { name: "title", notnull: 1, dflt_value: null, pk: 0 },
        { name: "description", notnull: 1, dflt_value: null, pk: 0 },
        { name: "status", notnull: 1, dflt_value: "'active'", pk: 0 },
        { name: "created_at", notnull: 1, dflt_value: null, pk: 0 },
        { name: "updated_at", notnull: 1, dflt_value: null, pk: 0 },
      ],
    );

    const evCols = db
      .prepare("PRAGMA table_info(learning_observation_evidence)")
      .all() as Array<{
      name: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }>;
    assert.deepEqual(
      evCols.map((col) => ({
        name: col.name,
        notnull: col.notnull,
        dflt_value: col.dflt_value,
        pk: col.pk,
      })),
      [
        { name: "observation_id", notnull: 1, dflt_value: null, pk: 1 },
        { name: "session_id", notnull: 1, dflt_value: null, pk: 2 },
        { name: "learning_path_id", notnull: 1, dflt_value: null, pk: 0 },
        { name: "note", notnull: 1, dflt_value: "''", pk: 0 },
        { name: "observed_at", notnull: 1, dflt_value: null, pk: 0 },
      ],
    );

    const indexNames = (
      db
        .prepare(
          `SELECT name FROM sqlite_master
           WHERE type = 'index' AND name NOT LIKE 'sqlite_autoindex_%'
           ORDER BY name ASC`,
        )
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    for (const expectedIndex of [
      "idx_practice_sessions_id_path_unique",
      "idx_learning_observations_id_path_unique",
      "idx_learning_observations_path_status_kind_updated",
      "idx_learning_observations_path_updated",
      "idx_learning_observation_evidence_obs_observed",
      "idx_learning_observation_evidence_session",
    ]) {
      assert.ok(
        indexNames.includes(expectedIndex),
        `Expected index ${expectedIndex} to exist`,
      );
    }

    const insertObs = db.prepare(
      `INSERT INTO learning_observations (
        id, learning_path_id, kind, title, description, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    // Reject invalid kind
    assert.throws(() => {
      insertObs.run(
        "obs-bad-kind",
        englishPath.id,
        "invalid_kind",
        "Title",
        "Description",
        "active",
        "2026-12-18T10:00:00.000Z",
        "2026-12-18T10:00:00.000Z",
      );
    });

    // Reject invalid status
    assert.throws(() => {
      insertObs.run(
        "obs-bad-status",
        englishPath.id,
        "recurring_error",
        "Title",
        "Description",
        "pending",
        "2026-12-18T10:00:00.000Z",
        "2026-12-18T10:00:00.000Z",
      );
    });

    // Reject status = 'resolved' for non-recurring_error kinds
    assert.throws(() => {
      insertObs.run(
        "obs-resolved-strength",
        englishPath.id,
        "demonstrated_strength",
        "Clear intonation",
        "Steady rhythm when asking questions.",
        "resolved",
        "2026-12-18T10:00:00.000Z",
        "2026-12-18T10:00:00.000Z",
      );
    });
    assert.throws(() => {
      insertObs.run(
        "obs-resolved-strategy",
        englishPath.id,
        "learning_strategy",
        "Paraphrase around unknown nouns",
        "Describe objects when stuck.",
        "resolved",
        "2026-12-18T10:00:00.000Z",
        "2026-12-18T10:00:00.000Z",
      );
    });

    // Reject empty or whitespace-only title or description (spaces, tabs, newlines)
    assert.throws(() => {
      insertObs.run(
        "obs-empty-title",
        englishPath.id,
        "recurring_error",
        " \t\n\r ",
        "Valid description",
        "active",
        "2026-12-18T10:00:00.000Z",
        "2026-12-18T10:00:00.000Z",
      );
    });
    assert.throws(() => {
      insertObs.run(
        "obs-empty-desc",
        englishPath.id,
        "recurring_error",
        "Valid title",
        "  \r\n\t ",
        "active",
        "2026-12-18T10:00:00.000Z",
        "2026-12-18T10:00:00.000Z",
      );
    });

    // Valid observations insert cleanly (including resolved recurring_error)
    insertObs.run(
      "obs-en-1",
      englishPath.id,
      "recurring_error",
      "Omitting third-person -s",
      "Drops -s in spontaneous present simple sentences.",
      "active",
      "2026-12-18T10:00:00.000Z",
      "2026-12-18T10:00:00.000Z",
    );
    insertObs.run(
      "obs-en-2",
      englishPath.id,
      "recurring_error",
      "Confusing make vs do",
      "Resolved after focused drills.",
      "resolved",
      "2026-12-18T10:05:00.000Z",
      "2026-12-18T10:05:00.000Z",
    );
    insertObs.run(
      "obs-pt-1",
      portuguesePath.id,
      "demonstrated_strength",
      "Natural nasal vowels",
      "Consistent pronunciation of -ão endings.",
      "active",
      "2026-12-18T10:10:00.000Z",
      "2026-12-18T10:10:00.000Z",
    );

    const insertEv = db.prepare(
      `INSERT INTO learning_observation_evidence (
        observation_id, session_id, learning_path_id, note, observed_at
      ) VALUES (?, ?, ?, ?, ?)`,
    );

    // Reject nonexistent observation or nonexistent session
    assert.throws(() => {
      insertEv.run(
        "obs-missing",
        englishSession1.id,
        englishPath.id,
        "",
        "2026-12-18T10:20:00.000Z",
      );
    });
    assert.throws(() => {
      insertEv.run(
        "obs-en-1",
        "session-missing",
        englishPath.id,
        "",
        "2026-12-18T10:20:00.000Z",
      );
    });

    // Reject cross-path evidence even if observation and session both exist
    assert.throws(() => {
      insertEv.run(
        "obs-en-1",
        portugueseSession.id,
        englishPath.id,
        "Cross-path mismatch",
        "2026-12-18T10:20:00.000Z",
      );
    });
    assert.throws(() => {
      insertEv.run(
        "obs-en-1",
        portugueseSession.id,
        portuguesePath.id,
        "Cross-path mismatch",
        "2026-12-18T10:20:00.000Z",
      );
    });

    // Same-path evidence inserts cleanly
    insertEv.run(
      "obs-en-1",
      englishSession1.id,
      englishPath.id,
      "Occurred twice while ordering.",
      "2026-12-18T10:20:00.000Z",
    );
    insertEv.run(
      "obs-en-1",
      englishSession2.id,
      englishPath.id,
      "Occurred once at check-in.",
      "2026-12-18T10:25:00.000Z",
    );
    insertEv.run(
      "obs-pt-1",
      portugueseSession.id,
      portuguesePath.id,
      "Pronounced pão clearly.",
      "2026-12-18T10:30:00.000Z",
    );

    // Reject duplicate (observation_id, session_id) pair
    assert.throws(() => {
      insertEv.run(
        "obs-en-1",
        englishSession1.id,
        englishPath.id,
        "Duplicate link",
        "2026-12-18T10:35:00.000Z",
      );
    });

    // Deleting a practice session cascades ONLY its evidence; observation survives
    assert.equal(sessionsRepo.delete(englishSession1.id), true);
    const remainingObsEn1 = db
      .prepare("SELECT id FROM learning_observations WHERE id = ?")
      .get("obs-en-1");
    assert.ok(remainingObsEn1);
    const remainingEn1Evidence = (
      db
        .prepare(
          `SELECT session_id FROM learning_observation_evidence
           WHERE observation_id = ?`,
        )
        .all("obs-en-1") as Array<{ session_id: string }>
    ).map((r) => r.session_id);
    assert.deepEqual(remainingEn1Evidence, [englishSession2.id]);

    // Deleting an observation cascades its evidence; practice session survives
    db.prepare("DELETE FROM learning_observations WHERE id = ?").run("obs-en-1");
    assert.equal(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS count FROM learning_observation_evidence
             WHERE observation_id = ?`,
          )
          .get("obs-en-1") as { count: number }
      ).count,
      0,
    );
    assert.ok(sessionsRepo.findById(englishSession2.id));

    // Deleting a learning path cascades its observations and evidence
    db.prepare("DELETE FROM learning_paths WHERE id = ?").run(
      portuguesePath.id,
    );
    assert.equal(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS count FROM learning_observations
             WHERE learning_path_id = ?`,
          )
          .get(portuguesePath.id) as { count: number }
      ).count,
      0,
    );
    assert.equal(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS count FROM learning_observation_evidence
             WHERE learning_path_id = ?`,
          )
          .get(portuguesePath.id) as { count: number }
      ).count,
      0,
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

test("migration 008 rolls back atomically on simulated failure leaving schema at version 7", () => {
  const { root, dbPath } = createTempDbPath("mpt-m008-rollback-");
  try {
    const db = openDatabase(dbPath);
    runMigrations(db, SCHEMA_007_MIGRATIONS);

    const failingMigration008: Migration = {
      version: learningObservationsMigration.version,
      name: learningObservationsMigration.name,
      up(database) {
        learningObservationsMigration.up(database);
        throw new Error("Simulated failure inside migration 008");
      },
    };

    assert.throws(
      () => runMigrations(db, [...SCHEMA_007_MIGRATIONS, failingMigration008]),
      /Simulated failure inside migration 008/,
    );

    const newTables = db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table'
           AND name IN ('learning_observations', 'learning_observation_evidence')`,
      )
      .all();
    assert.deepEqual(newTables, []);

    const versions = (
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version ASC")
        .all() as Array<{ version: number }>
    ).map((row) => row.version);
    assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.deepEqual(db.prepare("PRAGMA integrity_check").get(), {
      integrity_check: "ok",
    });

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
