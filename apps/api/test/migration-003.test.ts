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
import {
  MIGRATIONS,
  runMigrations,
  type Migration,
} from "../src/database/migrations/index.js";
import { LearnerProfileRepository } from "../src/database/repositories/learner-profile.repository.js";
import { LearningPathRepository } from "../src/database/repositories/learning-path.repository.js";
import { PracticeSessionRepository } from "../src/database/repositories/practice-session.repository.js";

const SCHEMA_002_MIGRATIONS = [
  initialSchemaMigration,
  independentLearningPathsMigration,
];

const SCHEMA_003_MIGRATIONS = [
  ...SCHEMA_002_MIGRATIONS,
  vocabularyItemsMigration,
];

function createTempDbPath(prefix: string): { root: string; dbPath: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, dbPath: join(root, "tutor.sqlite") };
}

function getIndexNames(db: SqliteDatabase): string[] {
  const rows = db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'index' AND name NOT LIKE 'sqlite_autoindex_%'
       ORDER BY name ASC`,
    )
    .all() as { name: string }[];
  return rows.map((row) => row.name);
}

test("migration 003 upgrades an empty schema-002 database cleanly and passes integrity checks", () => {
  const { root, dbPath } = createTempDbPath("mpt-m003-empty-");
  try {
    const db = openDatabase(dbPath);
    const step002 = runMigrations(db, SCHEMA_002_MIGRATIONS);
    assert.deepEqual(step002.applied, [1, 2]);

    const step003 = runMigrations(db, SCHEMA_003_MIGRATIONS);
    assert.deepEqual(step003.applied, [3]);
    assert.equal(step003.totalApplied, 3);

    const rerun = runMigrations(db, SCHEMA_003_MIGRATIONS);
    assert.deepEqual(rerun.applied, []);
    assert.equal(rerun.totalApplied, 3);

    const indexNames = getIndexNames(db);
    assert.ok(indexNames.includes("idx_practice_sessions_id_path_unique"));
    assert.ok(
      indexNames.includes("idx_vocabulary_items_path_normalized_unique"),
    );
    assert.ok(indexNames.includes("idx_vocabulary_items_path_status_term"));
    assert.ok(indexNames.includes("idx_vocabulary_items_source_session"));

    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    const integrity = db.prepare("PRAGMA integrity_check").get() as {
      integrity_check: string;
    };
    assert.equal(integrity.integrity_check, "ok");

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("migration 003 preserves existing learners, learning paths, and practice sessions", () => {
  const { root, dbPath } = createTempDbPath("mpt-m003-preserve-");
  try {
    const db = openDatabase(dbPath);
    runMigrations(db, SCHEMA_002_MIGRATIONS);

    const learnersRepo = new LearnerProfileRepository(db);
    const pathsRepo = new LearningPathRepository(db);

    const created = learnersRepo.createWithInitialPaths({
      displayName: "Mateo",
      supportLanguage: "Spanish",
    });
    const englishPath = created.learningPaths.find(
      (path) => path.targetLanguage === "English",
    )!;
    const updatedEnglish = pathsRepo.updateForLearner(
      created.id,
      englishPath.id,
      { cefrLevel: "B1", correctionMode: "after-every-reply" },
    )!;
    const sessionId = "session-003-preserve";
    const sessionTimestamp = "2026-12-01T10:00:00.000Z";
    db.prepare(
      `INSERT INTO practice_sessions (
        id, learner_id, learning_path_id, topic, status,
        target_language, support_language, cefr_level, correction_mode,
        summary_notes, started_at, ended_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
    ).run(
      sessionId,
      created.id,
      updatedEnglish.id,
      "Ordering at a cafe",
      "completed",
      updatedEnglish.targetLanguage,
      created.supportLanguage,
      "B1",
      updatedEnglish.correctionMode,
      sessionTimestamp,
      sessionTimestamp,
      sessionTimestamp,
      sessionTimestamp,
    );

    const learnersBefore = db
      .prepare("SELECT * FROM learner_profiles ORDER BY id")
      .all();
    const pathsBefore = db
      .prepare("SELECT * FROM learning_paths ORDER BY id")
      .all();
    const sessionsBefore = db
      .prepare("SELECT * FROM practice_sessions ORDER BY id")
      .all();

    const result = runMigrations(db, SCHEMA_003_MIGRATIONS);
    assert.deepEqual(result.applied, [3]);

    assert.deepEqual(
      db.prepare("SELECT * FROM learner_profiles ORDER BY id").all(),
      learnersBefore,
    );
    assert.deepEqual(
      db.prepare("SELECT * FROM learning_paths ORDER BY id").all(),
      pathsBefore,
    );
    assert.deepEqual(
      db.prepare("SELECT * FROM practice_sessions ORDER BY id").all(),
      sessionsBefore,
    );
    const reloadedSession = db
      .prepare("SELECT topic FROM practice_sessions WHERE id = ?")
      .get(sessionId) as { topic: string } | undefined;
    assert.equal(reloadedSession?.topic, "Ordering at a cafe");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("migration 003 rolls back atomically on failure leaving schema at version 2", () => {
  const { root, dbPath } = createTempDbPath("mpt-m003-rollback-");
  try {
    const db = openDatabase(dbPath);
    runMigrations(db, SCHEMA_002_MIGRATIONS);

    const failingMigration003: Migration = {
      version: vocabularyItemsMigration.version,
      name: vocabularyItemsMigration.name,
      up(database) {
        vocabularyItemsMigration.up(database);
        throw new Error("Simulated failure after creating vocabulary_items");
      },
    };

    assert.throws(
      () => runMigrations(db, [...SCHEMA_002_MIGRATIONS, failingMigration003]),
      /Simulated failure after creating vocabulary_items/,
    );

    const tableExists = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'vocabulary_items'`,
      )
      .get();
    assert.equal(tableExists, undefined);

    const appliedVersions = (
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version ASC")
        .all() as { version: number }[]
    ).map((row) => row.version);
    assert.deepEqual(appliedVersions, [1, 2]);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("migration 003 enforces composite same-path provenance FK, CHECK constraints, and clean cascades", () => {
  const { root, dbPath } = createTempDbPath("mpt-m003-fk-");
  try {
    const db = openDatabase(dbPath);
    runMigrations(db, MIGRATIONS);

    const learnersRepo = new LearnerProfileRepository(db);
    const pathsRepo = new LearningPathRepository(db);
    const sessionsRepo = new PracticeSessionRepository(db);

    const created = learnersRepo.createWithInitialPaths({
      displayName: "Mateo",
      supportLanguage: "Spanish",
    });
    const englishPath = created.learningPaths.find(
      (path) => path.targetLanguage === "English",
    )!;
    const portuguesePath = created.learningPaths.find(
      (path) => path.targetLanguage === "Portuguese",
    )!;

    pathsRepo.updateForLearner(created.id, englishPath.id, { cefrLevel: "B1" });
    const englishSession = sessionsRepo.create({
      learnerId: created.id,
      learningPathId: englishPath.id,
      topic: "English cafe",
      status: "completed",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });

    const insertVocab = db.prepare(
      `INSERT INTO vocabulary_items (
        id, learning_path_id, term, normalized_term, meaning,
        part_of_speech, status, source_session_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const now = "2026-12-18T12:00:00.000Z";

    // Same-path provenance succeeds
    insertVocab.run(
      "vocab-en-1",
      englishPath.id,
      "break the ice",
      "break the ice",
      "romper el hielo",
      "phrase",
      "active",
      englishSession.id,
      now,
      now,
    );

    // Cross-path provenance MUST be rejected by composite FK
    assert.throws(() => {
      insertVocab.run(
        "vocab-pt-cross",
        portuguesePath.id,
        "bom dia",
        "bom dia",
        "buenos días",
        "phrase",
        "active",
        englishSession.id,
        now,
        now,
      );
    });

    // Duplicate normalized_term on same path MUST be rejected even with different status
    assert.throws(() => {
      insertVocab.run(
        "vocab-en-dup",
        englishPath.id,
        "Break The Ice",
        "break the ice",
        "romper el hielo",
        null,
        "archived",
        null,
        now,
        now,
      );
    });

    // Invalid status or part_of_speech MUST be rejected by CHECK constraints
    assert.throws(() => {
      insertVocab.run(
        "vocab-en-bad-status",
        englishPath.id,
        "valid",
        "valid",
        "válido",
        null,
        "deleted",
        null,
        now,
        now,
      );
    });

    assert.throws(() => {
      insertVocab.run(
        "vocab-en-bad-pos",
        englishPath.id,
        "valid2",
        "valid2",
        "válido",
        "idiom",
        "active",
        null,
        now,
        now,
      );
    });

    // Deleting the learning path cascades cleanly to both practice_sessions and vocabulary_items
    // even when vocabulary_items.source_session_id references a session in that path.
    db.prepare("DELETE FROM learning_paths WHERE id = ?").run(englishPath.id);
    const remainingVocab = db
      .prepare("SELECT COUNT(*) AS count FROM vocabulary_items WHERE learning_path_id = ?")
      .get(englishPath.id) as { count: number };
    assert.equal(remainingVocab.count, 0);

    // Also verify deleting learner_profiles cascades cleanly when session + vocab exist
    pathsRepo.updateForLearner(created.id, portuguesePath.id, {
      cefrLevel: "A2",
    });
    const ptSession = sessionsRepo.create({
      learnerId: created.id,
      learningPathId: portuguesePath.id,
      topic: "Portuguese greetings",
      status: "completed",
      targetLanguage: "Portuguese",
      supportLanguage: "Spanish",
      cefrLevel: "A2",
      correctionMode: "important-mistakes-only",
    });
    insertVocab.run(
      "vocab-pt-1",
      portuguesePath.id,
      "tudo bem",
      "tudo bem",
      "todo bien",
      "phrase",
      "active",
      ptSession.id,
      now,
      now,
    );

    assert.equal(learnersRepo.delete(created.id), true);
    const totalVocab = db
      .prepare("SELECT COUNT(*) AS count FROM vocabulary_items")
      .get() as { count: number };
    assert.equal(totalVocab.count, 0);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
