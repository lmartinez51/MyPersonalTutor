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
import {
  MIGRATIONS,
  runMigrations,
  type Migration,
} from "../src/database/migrations/index.js";
import { LearnerProfileRepository } from "../src/database/repositories/learner-profile.repository.js";
import { LearningPathRepository } from "../src/database/repositories/learning-path.repository.js";
import { PracticeSessionRepository } from "../src/database/repositories/practice-session.repository.js";

const SCHEMA_003_MIGRATIONS = [
  initialSchemaMigration,
  independentLearningPathsMigration,
  vocabularyItemsMigration,
];

const SCHEMA_004_MIGRATIONS = [
  ...SCHEMA_003_MIGRATIONS,
  vocabularySpacedRepetitionMigration,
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

test("migration 004 upgrades an empty schema-003 database cleanly, creates indexes, and stays idempotent", () => {
  const { root, dbPath } = createTempDbPath("mpt-m004-empty-");
  try {
    const db = openDatabase(dbPath);
    const step003 = runMigrations(db, SCHEMA_003_MIGRATIONS);
    assert.deepEqual(step003.applied, [1, 2, 3]);

    const step004 = runMigrations(db, SCHEMA_004_MIGRATIONS);
    assert.deepEqual(step004.applied, [4]);
    assert.equal(step004.totalApplied, 4);

    const rerun = runMigrations(db, SCHEMA_004_MIGRATIONS);
    assert.deepEqual(rerun.applied, []);
    assert.equal(rerun.totalApplied, 4);

    const indexNames = getIndexNames(db);
    assert.ok(indexNames.includes("idx_vocabulary_review_states_due_item"));
    assert.ok(indexNames.includes("idx_vocabulary_review_events_item_reviewed"));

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

test("migration 004 backfills every preexisting vocabulary item with an immediately due new state without mutating vocabulary rows", () => {
  const { root, dbPath } = createTempDbPath("mpt-m004-backfill-");
  try {
    const db = openDatabase(dbPath);
    runMigrations(db, SCHEMA_003_MIGRATIONS);

    const learnersRepo = new LearnerProfileRepository(db);
    const pathsRepo = new LearningPathRepository(db);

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

    const sessionId = "session-004-backfill";
    const sessionTimestamp = "2026-12-01T09:00:00.000Z";
    db.prepare(
      `INSERT INTO practice_sessions (
        id, learner_id, learning_path_id, topic, status,
        target_language, support_language, cefr_level, correction_mode,
        summary_notes, started_at, ended_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
    ).run(
      sessionId,
      created.id,
      englishPath.id,
      "Cafe practice",
      "completed",
      "English",
      "Spanish",
      "B1",
      "important-mistakes-only",
      sessionTimestamp,
      sessionTimestamp,
      sessionTimestamp,
      sessionTimestamp,
    );

    const insertVocab = db.prepare(
      `INSERT INTO vocabulary_items (
        id, learning_path_id, term, normalized_term, meaning,
        part_of_speech, example_sentence, example_translation, notes,
        source_session_id, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    insertVocab.run(
      "vocab-en-active",
      englishPath.id,
      "break the ice",
      "break the ice",
      "romper el hielo",
      "phrase",
      "A warm greeting helps break the ice.",
      null,
      null,
      sessionId,
      "active",
      "2026-12-01T10:00:00.000Z",
      "2026-12-02T10:00:00.000Z",
    );

    insertVocab.run(
      "vocab-pt-archived",
      portuguesePath.id,
      "saudade",
      "saudade",
      "nostalgia",
      "noun",
      null,
      null,
      null,
      null,
      "archived",
      "2026-12-03T15:30:00.000Z",
      "2026-12-04T15:30:00.000Z",
    );

    const vocabBefore = db
      .prepare("SELECT * FROM vocabulary_items ORDER BY id ASC")
      .all();

    const migrated = runMigrations(db, SCHEMA_004_MIGRATIONS);
    assert.deepEqual(migrated.applied, [4]);

    // Existing vocabulary rows remain completely unchanged
    const vocabAfter = db
      .prepare("SELECT * FROM vocabulary_items ORDER BY id ASC")
      .all();
    assert.deepEqual(vocabAfter, vocabBefore);

    // Every preexisting item received exactly one backfilled review state
    const states = db
      .prepare(
        "SELECT * FROM vocabulary_review_states ORDER BY vocabulary_item_id ASC",
      )
      .all() as Array<Record<string, unknown>>;
    assert.equal(states.length, 2);

    assert.deepEqual(states[0], {
      vocabulary_item_id: "vocab-en-active",
      card_state: "new",
      ease_factor: 2.5,
      interval_days: 0,
      repetitions: 0,
      lapses: 0,
      due_at: "2026-12-01T10:00:00.000Z",
      last_reviewed_at: null,
      updated_at: "2026-12-01T10:00:00.000Z",
    });

    assert.deepEqual(states[1], {
      vocabulary_item_id: "vocab-pt-archived",
      card_state: "new",
      ease_factor: 2.5,
      interval_days: 0,
      repetitions: 0,
      lapses: 0,
      due_at: "2026-12-03T15:30:00.000Z",
      last_reviewed_at: null,
      updated_at: "2026-12-03T15:30:00.000Z",
    });

    // Rerunning migrations does not duplicate states or events
    const rerun = runMigrations(db, SCHEMA_004_MIGRATIONS);
    assert.deepEqual(rerun.applied, []);
    assert.equal(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM vocabulary_review_states")
          .get() as { count: number }
      ).count,
      2,
    );
    assert.equal(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM vocabulary_review_events")
          .get() as { count: number }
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

test("migration 004 rolls back atomically on failure leaving schema at version 3", () => {
  const { root, dbPath } = createTempDbPath("mpt-m004-rollback-");
  try {
    const db = openDatabase(dbPath);
    runMigrations(db, SCHEMA_003_MIGRATIONS);

    const failingMigration004: Migration = {
      version: vocabularySpacedRepetitionMigration.version,
      name: vocabularySpacedRepetitionMigration.name,
      up(database) {
        vocabularySpacedRepetitionMigration.up(database);
        throw new Error("Simulated failure inside migration 004");
      },
    };

    assert.throws(
      () => runMigrations(db, [...SCHEMA_003_MIGRATIONS, failingMigration004]),
      /Simulated failure inside migration 004/,
    );

    const statesTable = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'vocabulary_review_states'",
      )
      .get();
    const eventsTable = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'vocabulary_review_events'",
      )
      .get();
    assert.equal(statesTable, undefined);
    assert.equal(eventsTable, undefined);

    const versions = (
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version ASC")
        .all() as { version: number }[]
    ).map((row) => row.version);
    assert.deepEqual(versions, [1, 2, 3]);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("migration 004 enforces CHECK constraints, immutable review events, clean cascades, and provenance safety", () => {
  const { root, dbPath } = createTempDbPath("mpt-m004-constraints-");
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
    pathsRepo.updateForLearner(created.id, englishPath.id, { cefrLevel: "B1" });
    const session = sessionsRepo.create({
      learnerId: created.id,
      learningPathId: englishPath.id,
      topic: "Daily chat",
      status: "completed",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });

    const now = "2026-12-18T12:00:00.000Z";
    db.prepare(
      `INSERT INTO vocabulary_items (
        id, learning_path_id, term, normalized_term, meaning,
        source_session_id, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    ).run(
      "vocab-1",
      englishPath.id,
      "catch up",
      "catch up",
      "ponerse al día",
      session.id,
      now,
      now,
    );

    // Invalid state / ease / interval CHECK constraints reject bad rows
    assert.throws(() => {
      db.prepare(
        `INSERT INTO vocabulary_review_states (
          vocabulary_item_id, card_state, ease_factor, interval_days,
          repetitions, lapses, due_at, last_reviewed_at, updated_at
        ) VALUES (?, 'invalid', 2.5, 0, 0, 0, ?, NULL, ?)`,
      ).run("vocab-1", now, now);
    });

    assert.throws(() => {
      db.prepare(
        `INSERT INTO vocabulary_review_states (
          vocabulary_item_id, card_state, ease_factor, interval_days,
          repetitions, lapses, due_at, last_reviewed_at, updated_at
        ) VALUES (?, 'new', 1.2, 0, 0, 0, ?, NULL, ?)`,
      ).run("vocab-1", now, now);
    });

    assert.throws(() => {
      db.prepare(
        `INSERT INTO vocabulary_review_states (
          vocabulary_item_id, card_state, ease_factor, interval_days,
          repetitions, lapses, due_at, last_reviewed_at, updated_at
        ) VALUES (?, 'review', 2.5, 366, 1, 0, ?, ?, ?)`,
      ).run("vocab-1", now, now, now);
    });

    // Valid state + event
    db.prepare(
      `INSERT INTO vocabulary_review_states (
        vocabulary_item_id, card_state, ease_factor, interval_days,
        repetitions, lapses, due_at, last_reviewed_at, updated_at
      ) VALUES (?, 'review', 2.5, 1, 1, 0, ?, ?, ?)`,
    ).run("vocab-1", "2026-12-19T12:00:00.000Z", now, now);

    db.prepare(
      `INSERT INTO vocabulary_review_events (
        id, vocabulary_item_id, rating, reviewed_at,
        due_at_before, due_at_after,
        card_state_before, card_state_after,
        interval_days_before, interval_days_after,
        ease_factor_before, ease_factor_after,
        repetitions_before, repetitions_after,
        lapses_before, lapses_after
      ) VALUES (?, ?, 'good', ?, ?, ?, 'new', 'review', 0, 1, 2.5, 2.5, 0, 1, 0, 0)`,
    ).run("evt-1", "vocab-1", now, now, "2026-12-19T12:00:00.000Z");

    // Trigger prevents mutating immutable review events
    assert.throws(() => {
      db.prepare(
        "UPDATE vocabulary_review_events SET rating = 'easy' WHERE id = ?",
      ).run("evt-1");
    }, /immutable/i);

    // Archiving does not affect review state, review events, or provenance
    db.prepare(
      "UPDATE vocabulary_items SET status = 'archived' WHERE id = ?",
    ).run("vocab-1");
    assert.equal(
      (
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM vocabulary_review_states WHERE vocabulary_item_id = ?",
          )
          .get("vocab-1") as { count: number }
      ).count,
      1,
    );
    assert.equal(
      (
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM vocabulary_review_events WHERE vocabulary_item_id = ?",
          )
          .get("vocab-1") as { count: number }
      ).count,
      1,
    );

    // Permanently deleting the vocabulary item cascades cleanly to review state & events without breaking practice_sessions
    db.prepare("DELETE FROM vocabulary_items WHERE id = ?").run("vocab-1");
    assert.equal(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM vocabulary_review_states")
          .get() as { count: number }
      ).count,
      0,
    );
    assert.equal(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM vocabulary_review_events")
          .get() as { count: number }
      ).count,
      0,
    );
    assert.equal(sessionsRepo.findById(session.id)?.id, session.id);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);

    closeDatabase(db);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
