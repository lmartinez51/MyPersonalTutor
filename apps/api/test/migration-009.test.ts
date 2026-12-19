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
import { sessionLearningAnalysisJobsMigration } from "../src/database/migrations/009_session_learning_analysis_jobs.js";
import {
  MIGRATIONS,
  runMigrations,
  type Migration,
} from "../src/database/migrations/index.js";
import { LearnerProfileRepository } from "../src/database/repositories/learner-profile.repository.js";
import { LearningPathRepository } from "../src/database/repositories/learning-path.repository.js";
import { PracticeSessionRepository } from "../src/database/repositories/practice-session.repository.js";

const SCHEMA_008_MIGRATIONS = [
  initialSchemaMigration,
  independentLearningPathsMigration,
  vocabularyItemsMigration,
  vocabularySpacedRepetitionMigration,
  sessionLifecycleRecoveryMigration,
  practiceSessionSummariesMigration,
  sessionSummarySessionIdNotNullMigration,
  learningObservationsMigration,
];

function createTempDbPath(prefix: string): { root: string; dbPath: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, dbPath: join(root, "tutor.sqlite") };
}

test("migration 009 upgrades a schema-008 database, enforces queue invariants and transcript retention checks, and cascades on session delete", () => {
  const { root, dbPath } = createTempDbPath("mpt-m009-upgrade-");
  try {
    const db = openDatabase(dbPath);
    const step008 = runMigrations(db, SCHEMA_008_MIGRATIONS);
    assert.deepEqual(step008.applied, [1, 2, 3, 4, 5, 6, 7, 8]);

    const learnersRepo = new LearnerProfileRepository(db);
    const pathsRepo = new LearningPathRepository(db);
    const sessionsRepo = new PracticeSessionRepository(db);

    const learner = learnersRepo.createWithInitialPaths({
      displayName: "Mateo",
      supportLanguage: "Spanish",
    });
    const englishPath = learner.learningPaths.find(
      (p) => p.targetLanguage === "English",
    )!;
    const portuguesePath = learner.learningPaths.find(
      (p) => p.targetLanguage === "Portuguese",
    )!;
    pathsRepo.updateForLearner(learner.id, englishPath.id, { cefrLevel: "B1" });
    pathsRepo.updateForLearner(learner.id, portuguesePath.id, {
      cefrLevel: "A2",
    });

    const englishSession = sessionsRepo.create({
      learnerId: learner.id,
      learningPathId: englishPath.id,
      topic: "Ordering coffee",
      status: "completed",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });

    const preSessions = db
      .prepare("SELECT * FROM practice_sessions ORDER BY id ASC")
      .all();

    // Apply migration 009
    const step009 = runMigrations(db, MIGRATIONS);
    assert.deepEqual(step009.applied, [9]);
    assert.equal(step009.totalApplied, 9);

    // Idempotent rerun applies nothing
    const rerun = runMigrations(db, MIGRATIONS);
    assert.deepEqual(rerun.applied, []);
    assert.equal(rerun.totalApplied, 9);

    // Existing rows are untouched
    assert.deepEqual(
      db.prepare("SELECT * FROM practice_sessions ORDER BY id ASC").all(),
      preSessions,
    );

    // Verify table schema & indexes
    const cols = db
      .prepare("PRAGMA table_info(session_learning_analysis_jobs)")
      .all() as Array<{ name: string; notnull: number; pk: number }>;
    assert.deepEqual(
      cols.map((c) => ({ name: c.name, notnull: c.notnull, pk: c.pk })),
      [
        { name: "session_id", notnull: 1, pk: 1 },
        { name: "learning_path_id", notnull: 1, pk: 0 },
        { name: "status", notnull: 1, pk: 0 },
        { name: "transcript_payload", notnull: 0, pk: 0 },
        { name: "attempt_count", notnull: 1, pk: 0 },
        { name: "next_retry_at", notnull: 0, pk: 0 },
        { name: "lease_expires_at", notnull: 0, pk: 0 },
        { name: "expires_at", notnull: 1, pk: 0 },
        { name: "completed_at", notnull: 0, pk: 0 },
        { name: "error_code", notnull: 0, pk: 0 },
        { name: "created_at", notnull: 1, pk: 0 },
        { name: "updated_at", notnull: 1, pk: 0 },
      ],
    );

    const indexNames = (
      db
        .prepare(
          `SELECT name FROM sqlite_master
           WHERE type = 'index' AND name NOT LIKE 'sqlite_autoindex_%'`,
        )
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    for (const expected of [
      "idx_session_analysis_jobs_pending",
      "idx_session_analysis_jobs_lease",
      "idx_session_analysis_jobs_expires",
    ]) {
      assert.ok(indexNames.includes(expected), `Missing index ${expected}`);
    }

    const insertJob = db.prepare(
      `INSERT INTO session_learning_analysis_jobs (
        session_id, learning_path_id, status, transcript_payload,
        attempt_count, next_retry_at, lease_expires_at, expires_at,
        completed_at, error_code, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const now = "2026-12-18T10:00:00.000Z";
    const expires = "2026-12-19T10:00:00.000Z";

    // Reject cross-path FK mismatch
    assert.throws(() => {
      insertJob.run(
        englishSession.id,
        portuguesePath.id,
        "queued",
        "[]",
        0,
        null,
        null,
        expires,
        null,
        null,
        now,
        now,
      );
    });

    // Reject terminal statuses that still contain a non-NULL transcript_payload
    for (const terminalStatus of ["completed", "failed", "skipped"] as const) {
      assert.throws(() => {
        insertJob.run(
          englishSession.id,
          englishPath.id,
          terminalStatus,
          '[{"role":"user","text":"hello"}]',
          1,
          null,
          null,
          expires,
          now,
          null,
          now,
          now,
        );
      }, `Expected ${terminalStatus} with non-NULL transcript_payload to fail CHECK`);
    }

    // Reject invalid status
    assert.throws(() => {
      insertJob.run(
        englishSession.id,
        englishPath.id,
        "invalid_status",
        null,
        0,
        null,
        null,
        expires,
        null,
        null,
        now,
        now,
      );
    });

    // Valid queued job inserts cleanly
    insertJob.run(
      englishSession.id,
      englishPath.id,
      "queued",
      '[{"role":"user","text":"I go to work yesterday"}]',
      0,
      null,
      null,
      expires,
      null,
      null,
      now,
      now,
    );

    // Reject second job for same session (PK uniqueness)
    assert.throws(() => {
      insertJob.run(
        englishSession.id,
        englishPath.id,
        "queued",
        "[]",
        0,
        null,
        null,
        expires,
        null,
        null,
        now,
        now,
      );
    });

    // Deleting parent session cascades the analysis job and its transcript payload
    assert.equal(sessionsRepo.delete(englishSession.id), true);
    const remainingJobs = (
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM session_learning_analysis_jobs WHERE session_id = ?",
        )
        .get(englishSession.id) as { count: number }
    ).count;
    assert.equal(remainingJobs, 0);

    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.deepEqual(db.prepare("PRAGMA integrity_check").get(), {
      integrity_check: "ok",
    });

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("migration 009 rolls back atomically on simulated failure leaving schema at version 8", () => {
  const { root, dbPath } = createTempDbPath("mpt-m009-rollback-");
  try {
    const db = openDatabase(dbPath);
    runMigrations(db, SCHEMA_008_MIGRATIONS);

    const failingMigration009: Migration = {
      version: sessionLearningAnalysisJobsMigration.version,
      name: sessionLearningAnalysisJobsMigration.name,
      up(database) {
        sessionLearningAnalysisJobsMigration.up(database);
        throw new Error("Simulated failure inside migration 009");
      },
    };

    assert.throws(
      () => runMigrations(db, [...SCHEMA_008_MIGRATIONS, failingMigration009]),
      /Simulated failure inside migration 009/,
    );

    const jobTable = db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name = 'session_learning_analysis_jobs'`,
      )
      .get();
    assert.equal(jobTable, undefined);

    const versions = (
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version ASC")
        .all() as Array<{ version: number }>
    ).map((r) => r.version);
    assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.deepEqual(db.prepare("PRAGMA integrity_check").get(), {
      integrity_check: "ok",
    });

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
