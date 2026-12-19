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
import {
  MIGRATIONS,
  runMigrations,
  type Migration,
} from "../src/database/migrations/index.js";

const MIGRATIONS_UP_TO_002 = [
  initialSchemaMigration,
  independentLearningPathsMigration,
];
import { LearningPathRepository } from "../src/database/repositories/learning-path.repository.js";
import { LearnerProfileRepository } from "../src/database/repositories/learner-profile.repository.js";
import { ConflictError } from "../src/plugins/error-handler.js";

const MATEO_ID = "11111111-1111-4111-8111-111111111111";
const LUCIA_ID = "22222222-2222-4222-8222-222222222222";

const SESSION_COLUMNS = [
  "id",
  "learner_id",
  "topic",
  "status",
  "target_language",
  "support_language",
  "cefr_level",
  "correction_mode",
  "summary_notes",
  "started_at",
  "ended_at",
  "created_at",
  "updated_at",
] as const;

interface IndexMeta {
  name: string;
  tbl_name: string;
  sql: string | null;
}

function getUserIndexes(db: SqliteDatabase): IndexMeta[] {
  return db
    .prepare(
      `SELECT name, tbl_name, sql
       FROM sqlite_master
       WHERE type = 'index' AND name NOT LIKE 'sqlite_autoindex_%'
       ORDER BY name ASC`,
    )
    .all() as IndexMeta[];
}

function seedLegacySchema001Database(db: SqliteDatabase): void {
  const step1 = runMigrations(db, [initialSchemaMigration]);
  assert.deepEqual(step1.applied, [1]);

  db.prepare(
    `INSERT INTO learner_profiles (
      id, display_name, target_language, support_language,
      cefr_level, correction_mode, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    MATEO_ID,
    "Mateo",
    "English",
    "Spanish",
    "B1",
    "important-mistakes-only",
    "2026-10-01T10:00:00.000Z",
    "2026-11-01T10:00:00.000Z",
  );

  db.prepare(
    `INSERT INTO learner_profiles (
      id, display_name, target_language, support_language,
      cefr_level, correction_mode, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    LUCIA_ID,
    "Lucia",
    "Japanese",
    "Spanish",
    "B2",
    "end-of-session",
    "2026-10-05T10:00:00.000Z",
    "2026-11-05T10:00:00.000Z",
  );

  const insertLegacySession = db.prepare(
    `INSERT INTO practice_sessions (
      id, learner_id, topic, status, target_language, support_language,
      cefr_level, correction_mode, summary_notes,
      started_at, ended_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  // Mateo's historical English session (older CEFR A2 snapshot must remain intact)
  insertLegacySession.run(
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    MATEO_ID,
    "Ordering at a cafe",
    "completed",
    "English",
    "Spanish",
    "A2",
    "after-every-reply",
    "Good cafe vocabulary",
    "2026-10-10T10:00:00.000Z",
    "2026-10-10T10:20:00.000Z",
    "2026-10-10T10:00:00.000Z",
    "2026-10-10T10:20:00.000Z",
  );

  // Mateo's earliest Portuguese session (lowercase casing variant)
  insertLegacySession.run(
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
    MATEO_ID,
    "Basic greetings",
    "completed",
    "portuguese",
    "Spanish",
    "A1",
    "important-mistakes-only",
    "First Portuguese practice",
    "2026-10-12T10:00:00.000Z",
    "2026-10-12T10:15:00.000Z",
    "2026-10-12T10:00:00.000Z",
    "2026-10-12T10:15:00.000Z",
  );

  // Mateo's second Portuguese session (Title Case variant)
  insertLegacySession.run(
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
    MATEO_ID,
    "Asking for directions",
    "completed",
    "Portuguese",
    "Spanish",
    "A1",
    "end-of-session",
    "Practiced street directions",
    "2026-10-16T10:00:00.000Z",
    "2026-10-16T10:25:00.000Z",
    "2026-10-16T10:00:00.000Z",
    "2026-10-16T10:25:00.000Z",
  );

  // Mateo's latest Portuguese session (UPPERCASE variant -> drives reconstructed Portuguese path settings)
  insertLegacySession.run(
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5",
    MATEO_ID,
    "Ordering lunch at a market",
    "completed",
    "PORTUGUESE",
    "Spanish",
    "A2",
    "after-every-reply",
    "Confident ordering food",
    "2026-10-20T10:00:00.000Z",
    "2026-10-20T10:25:00.000Z",
    "2026-10-20T10:00:00.000Z",
    "2026-10-20T10:25:00.000Z",
  );

  // Mateo's legacy French session (must reconstruct French legacy path)
  insertLegacySession.run(
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4",
    MATEO_ID,
    "At the bakery",
    "cancelled",
    "French",
    "Spanish",
    "A1",
    "end-of-session",
    null,
    "2026-10-22T10:00:00.000Z",
    "2026-10-22T10:05:00.000Z",
    "2026-10-22T10:00:00.000Z",
    "2026-10-22T10:05:00.000Z",
  );

  // Lucia's legacy Japanese session
  insertLegacySession.run(
    "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
    LUCIA_ID,
    "Job interview prep",
    "completed",
    "Japanese",
    "Spanish",
    "B2",
    "end-of-session",
    "Polite keigo practice",
    "2026-10-25T10:00:00.000Z",
    "2026-10-25T10:30:00.000Z",
    "2026-10-25T10:00:00.000Z",
    "2026-10-25T10:30:00.000Z",
  );
}

test("migration 002 cleanly upgrades an empty schema-001 database without fabricating rows", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "mpt-mig002-empty-"));
  const db = openDatabase(join(tempRoot, "empty.sqlite"));

  try {
    const step1 = runMigrations(db, [initialSchemaMigration]);
    assert.deepEqual(step1.applied, [1]);

    const step2 = runMigrations(db, MIGRATIONS_UP_TO_002);
    assert.deepEqual(step2.applied, [2]);
    assert.equal(step2.totalApplied, 2);

    const appliedVersions = (
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version ASC")
        .all() as Array<{ version: number }>
    ).map((row) => row.version);
    assert.deepEqual(appliedVersions, [1, 2]);

    const tables = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC",
        )
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    assert.deepEqual(tables, [
      "learner_profiles",
      "learning_paths",
      "practice_sessions",
      "schema_migrations",
    ]);

    const indexNames = getUserIndexes(db).map((idx) => idx.name);
    assert.deepEqual(indexNames, [
      "idx_learning_paths_learner_created",
      "idx_learning_paths_learner_language_unique",
      "idx_practice_sessions_learner_created",
      "idx_practice_sessions_path_created",
    ]);

    assert.equal(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM learner_profiles")
          .get() as { count: number }
      ).count,
      0,
    );
    assert.equal(
      (
        db.prepare("SELECT COUNT(*) AS count FROM learning_paths").get() as {
          count: number;
        }
      ).count,
      0,
    );
    assert.equal(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM practice_sessions")
          .get() as { count: number }
      ).count,
      0,
    );

    assert.deepEqual(db.pragma("foreign_keys"), [{ foreign_keys: 1 }]);
    assert.deepEqual(db.pragma("foreign_key_check"), []);
    assert.deepEqual(db.pragma("integrity_check"), [{ integrity_check: "ok" }]);
  } finally {
    closeDatabase(db);
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("migration 002 preserves all learner and session fields, reconciles case variants, passes integrity checks, and stays idempotent", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "mpt-mig002-test-"));
  const db = openDatabase(join(tempRoot, "legacy.sqlite"));

  try {
    seedLegacySchema001Database(db);

    const preLearners = db
      .prepare("SELECT * FROM learner_profiles ORDER BY id ASC")
      .all() as Array<Record<string, unknown>>;
    const preSessions = db
      .prepare("SELECT * FROM practice_sessions ORDER BY id ASC")
      .all() as Array<Record<string, unknown>>;
    assert.equal(preLearners.length, 2);
    assert.equal(preSessions.length, 6);

    // Run migrations through 002 (applies 002)
    const step2 = runMigrations(db, MIGRATIONS_UP_TO_002);
    assert.deepEqual(step2.applied, [2]);
    assert.equal(step2.totalApplied, 2);

    // Verify legacy columns were dropped from learner_profiles
    const learnerColumns = (
      db.prepare("PRAGMA table_info(learner_profiles)").all() as Array<{
        name: string;
      }>
    ).map((col) => col.name);
    assert.deepEqual(learnerColumns, [
      "id",
      "display_name",
      "support_language",
      "created_at",
      "updated_at",
    ]);

    // Verify post-migration SQLite integrity, FK enforcement, and recreated indexes
    assert.deepEqual(db.pragma("foreign_keys"), [{ foreign_keys: 1 }]);
    assert.deepEqual(db.pragma("foreign_key_check"), []);
    assert.deepEqual(db.pragma("integrity_check"), [{ integrity_check: "ok" }]);

    const orphanCount = (
      db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM practice_sessions ps
           LEFT JOIN learning_paths lp ON ps.learning_path_id = lp.id
           WHERE lp.id IS NULL`,
        )
        .get() as { count: number }
    ).count;
    assert.equal(orphanCount, 0);

    const ownershipMismatchCount = (
      db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM practice_sessions ps
           JOIN learning_paths lp ON ps.learning_path_id = lp.id
           WHERE ps.learner_id != lp.learner_id`,
        )
        .get() as { count: number }
    ).count;
    assert.equal(ownershipMismatchCount, 0);

    const indexes = getUserIndexes(db);
    const indexByName = new Map(indexes.map((idx) => [idx.name, idx]));
    assert.ok(indexByName.has("idx_practice_sessions_learner_created"));
    assert.ok(indexByName.has("idx_practice_sessions_path_created"));
    const uniquePathIndex = indexByName.get(
      "idx_learning_paths_learner_language_unique",
    );
    assert.ok(uniquePathIndex);
    assert.match(uniquePathIndex.sql ?? "", /CREATE UNIQUE INDEX/i);
    assert.match(uniquePathIndex.sql ?? "", /lower\(target_language\)/i);

    // Exact field-by-field preservation of learner_profiles rows
    const postLearners = db
      .prepare("SELECT * FROM learner_profiles ORDER BY id ASC")
      .all() as Array<Record<string, unknown>>;
    assert.equal(postLearners.length, preLearners.length);
    for (let i = 0; i < preLearners.length; i++) {
      for (const col of [
        "id",
        "display_name",
        "support_language",
        "created_at",
        "updated_at",
      ] as const) {
        assert.equal(
          postLearners[i]![col],
          preLearners[i]![col],
          `Learner column ${col} changed during migration`,
        );
      }
    }

    // Exact field-by-field preservation of every historical practice_sessions row (including stored casing)
    const postSessions = db
      .prepare("SELECT * FROM practice_sessions ORDER BY id ASC")
      .all() as Array<Record<string, unknown>>;
    assert.equal(postSessions.length, preSessions.length);
    for (let i = 0; i < preSessions.length; i++) {
      const before = preSessions[i]!;
      const after = postSessions[i]!;
      for (const col of SESSION_COLUMNS) {
        assert.equal(
          after[col],
          before[col],
          `Session ${String(before.id)} column ${col} changed during migration`,
        );
      }
    }

    const learnersRepo = new LearnerProfileRepository(db);
    const pathsRepo = new LearningPathRepository(db);

    assert.equal(learnersRepo.findById(MATEO_ID)?.displayName, "Mateo");
    assert.equal(learnersRepo.findById(LUCIA_ID)?.displayName, "Lucia");

    // Mateo's learning paths: English (from profile), single reconciled Portuguese (from latest PT session), French (legacy session)
    const mateoPaths = pathsRepo.listByLearner(MATEO_ID);
    assert.deepEqual(
      mateoPaths.map((p) => p.targetLanguage),
      ["English", "Portuguese", "French"],
    );
    const mateoEnglish = mateoPaths[0]!;
    const mateoPortuguese = mateoPaths[1]!;
    const mateoFrench = mateoPaths[2]!;

    assert.equal(mateoEnglish.cefrLevel, "B1");
    assert.equal(mateoEnglish.correctionMode, "important-mistakes-only");

    assert.equal(mateoPortuguese.cefrLevel, "A2");
    assert.equal(mateoPortuguese.correctionMode, "after-every-reply");

    assert.equal(mateoFrench.cefrLevel, "A1");
    assert.equal(mateoFrench.correctionMode, "end-of-session");

    // Lucia's learning paths: English (null CEFR), Portuguese (null CEFR), Japanese (from profile)
    const luciaPaths = pathsRepo.listByLearner(LUCIA_ID);
    assert.deepEqual(
      luciaPaths.map((p) => p.targetLanguage),
      ["English", "Portuguese", "Japanese"],
    );
    assert.equal(luciaPaths[0]!.cefrLevel, null);
    assert.equal(luciaPaths[1]!.cefrLevel, null);
    assert.equal(luciaPaths[2]!.cefrLevel, "B2");
    assert.equal(luciaPaths[2]!.correctionMode, "end-of-session");

    // Verify each historical session references the path matching its own historical target language
    const findSessionRow = (id: string) =>
      db
        .prepare(
          `SELECT id, learning_path_id, target_language
           FROM practice_sessions
           WHERE id = ?`,
        )
        .get(id) as
        | { id: string; learning_path_id: string; target_language: string }
        | undefined;

    const s1 = findSessionRow("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");
    const s2 = findSessionRow("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2");
    const s3 = findSessionRow("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3");
    const s4 = findSessionRow("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4");
    const s5 = findSessionRow("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5");
    const s6 = findSessionRow("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1");

    assert.ok(s1 && s2 && s3 && s4 && s5 && s6);

    assert.equal(s1.learning_path_id, mateoEnglish.id);
    assert.equal(s1.target_language, "English");

    assert.equal(s2.learning_path_id, mateoPortuguese.id);
    assert.equal(s2.target_language, "portuguese");

    assert.equal(s3.learning_path_id, mateoPortuguese.id);
    assert.equal(s3.target_language, "Portuguese");

    assert.equal(s5.learning_path_id, mateoPortuguese.id);
    assert.equal(s5.target_language, "PORTUGUESE");

    assert.equal(s4.learning_path_id, mateoFrench.id);
    assert.equal(s4.target_language, "French");

    assert.equal(s6.learning_path_id, luciaPaths[2]!.id);
    assert.equal(s6.target_language, "Japanese");

    // Idempotency check
    const rerun = runMigrations(db, MIGRATIONS_UP_TO_002);
    assert.deepEqual(rerun.applied, []);
    assert.equal(rerun.totalApplied, 2);
    assert.equal(pathsRepo.listByLearner(MATEO_ID).length, 3);
    assert.equal(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM practice_sessions")
          .get() as { count: number }
      ).count,
      6,
    );

    // Case-insensitive uniqueness constraint per learner
    assert.throws(
      () =>
        pathsRepo.create({
          learnerId: MATEO_ID,
          targetLanguage: "ENGLISH",
        }),
      ConflictError,
    );
    assert.throws(
      () =>
        pathsRepo.create({
          learnerId: MATEO_ID,
          targetLanguage: "  portuguese  ",
        }),
      ConflictError,
    );
  } finally {
    closeDatabase(db);
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("migration 002 rolls back completely to schema 001 when a failure occurs after practice_sessions replacement", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "mpt-mig002-rollback-"));
  const dbPath = join(tempRoot, "rollback.sqlite");
  let db = openDatabase(dbPath);

  try {
    seedLegacySchema001Database(db);

    const originalLearners = db
      .prepare("SELECT * FROM learner_profiles ORDER BY id ASC")
      .all();
    const originalSessions = db
      .prepare("SELECT * FROM practice_sessions ORDER BY id ASC")
      .all();

    // Test-only proxy injecting a crash during migration 002's final DROP COLUMN block,
    // AFTER learning_paths creation, practice_sessions DROP, and practice_sessions_v2 RENAME.
    let dropAndRenameRan = false;
    const failingProxyDb: SqliteDatabase = {
      get open() {
        return db.open;
      },
      pragma: (sql) => db.pragma(sql),
      prepare: (sql) => db.prepare(sql),
      transaction: (fn) => db.transaction(fn),
      close: () => db.close(),
      exec(sql: string) {
        if (
          sql.includes("DROP TABLE practice_sessions") &&
          sql.includes("ALTER TABLE practice_sessions_v2 RENAME TO practice_sessions")
        ) {
          db.exec(sql);
          dropAndRenameRan = true;
          return;
        }
        if (sql.includes("DROP COLUMN target_language")) {
          db.exec("ALTER TABLE learner_profiles DROP COLUMN target_language;");
          throw new Error(
            "Injected test failure mid-way through migration 002 DROP COLUMN",
          );
        }
        db.exec(sql);
      },
    };

    assert.throws(
      () => runMigrations(failingProxyDb, MIGRATIONS),
      /Injected test failure mid-way through migration 002 DROP COLUMN/,
    );
    assert.equal(dropAndRenameRan, true);

    // Close and reopen from disk to verify full durable rollback
    closeDatabase(db);
    db = openDatabase(dbPath);

    const tables = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC",
        )
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    assert.deepEqual(tables, [
      "learner_profiles",
      "practice_sessions",
      "schema_migrations",
    ]);

    const appliedVersions = (
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version ASC")
        .all() as Array<{ version: number }>
    ).map((row) => row.version);
    assert.deepEqual(appliedVersions, [1]);

    const learnerColumns = (
      db.prepare("PRAGMA table_info(learner_profiles)").all() as Array<{
        name: string;
      }>
    ).map((col) => col.name);
    assert.deepEqual(learnerColumns, [
      "id",
      "display_name",
      "target_language",
      "support_language",
      "cefr_level",
      "correction_mode",
      "created_at",
      "updated_at",
    ]);

    const sessionColumns = (
      db.prepare("PRAGMA table_info(practice_sessions)").all() as Array<{
        name: string;
      }>
    ).map((col) => col.name);
    assert.equal(sessionColumns.includes("learning_path_id"), false);

    assert.deepEqual(
      db.prepare("SELECT * FROM learner_profiles ORDER BY id ASC").all(),
      originalLearners,
    );
    assert.deepEqual(
      db.prepare("SELECT * FROM practice_sessions ORDER BY id ASC").all(),
      originalSessions,
    );

    const indexNames = getUserIndexes(db).map((idx) => idx.name);
    assert.deepEqual(indexNames, ["idx_practice_sessions_learner_created"]);

    assert.deepEqual(db.pragma("foreign_key_check"), []);
    assert.deepEqual(db.pragma("integrity_check"), [{ integrity_check: "ok" }]);
  } finally {
    closeDatabase(db);
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("migration runner rolls back atomically if a subsequent migration fails mid-transaction", () => {
  const db = openDatabase(":memory:");

  try {
    const base = runMigrations(db, MIGRATIONS);
    assert.deepEqual(base.applied, [1, 2, 3, 4, 5, 6, 7, 8, 9]);

    const failingMigration: Migration = {
      version: 99,
      name: "999_intentional_failure",
      up(database) {
        database.exec("CREATE TABLE should_roll_back (id TEXT PRIMARY KEY)");
        throw new Error("Simulated migration crash");
      },
    };

    assert.throws(
      () => runMigrations(db, [...MIGRATIONS, failingMigration]),
      /Simulated migration crash/,
    );

    const tableCheck = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'should_roll_back'",
      )
      .get();
    assert.equal(tableCheck, undefined);

    const versionCount = db
      .prepare("SELECT COUNT(*) AS total FROM schema_migrations")
      .get() as { total: number };
    assert.equal(versionCount.total, 9);
  } finally {
    closeDatabase(db);
  }
});
