import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DATA_EXPORT_FORMAT,
  DATA_EXPORT_FORMAT_VERSION,
  DELETE_ALL_DATA_CONFIRMATION_TEXT,
  type DeleteAllLocalDataResponse,
  type LearnerProfileWithPaths,
  type LocalDataExport,
  type PracticeSession,
  type VocabularyItem,
} from "@mypersonaltutor/shared";
import { buildApp } from "../src/app.js";
import { closeDatabase, openDatabase } from "../src/database/connection.js";
import { runMigrations } from "../src/database/migrations/index.js";

const LEARNER_TABLES = [
  "learner_profiles",
  "learning_paths",
  "practice_sessions",
  "practice_session_summaries",
  "vocabulary_items",
  "vocabulary_review_states",
  "vocabulary_review_events",
  "learning_observations",
  "learning_observation_evidence",
  "session_learning_analysis_jobs",
] as const;

function countTableRows(
  db: ReturnType<typeof openDatabase>,
  tableName: string,
): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS count FROM ${tableName}`)
    .get() as { count: number };
  return row.count;
}

async function seedRichMultiLearnerDatabase(
  app: ReturnType<typeof buildApp>,
  db: ReturnType<typeof openDatabase>,
) {
  // Learner 1
  const l1Res = await app.inject({
    method: "POST",
    url: "/api/learners",
    payload: { displayName: "Mateo", supportLanguage: "Spanish" },
  });
  assert.equal(l1Res.statusCode, 201);
  const learner1 = (l1Res.json() as { data: LearnerProfileWithPaths }).data;
  const l1English = learner1.learningPaths.find(
    (p) => p.targetLanguage === "English",
  )!;
  await app.inject({
    method: "PATCH",
    url: `/api/learners/${learner1.id}/paths/${l1English.id}`,
    payload: { cefrLevel: "B1", correctionMode: "important-mistakes-only" },
  });

  // Learner 2
  const l2Res = await app.inject({
    method: "POST",
    url: "/api/learners",
    payload: { displayName: "Sofia", supportLanguage: "Spanish" },
  });
  assert.equal(l2Res.statusCode, 201);
  const learner2 = (l2Res.json() as { data: LearnerProfileWithPaths }).data;
  const l2Portuguese = learner2.learningPaths.find(
    (p) => p.targetLanguage === "Portuguese",
  )!;
  await app.inject({
    method: "PATCH",
    url: `/api/learners/${learner2.id}/paths/${l2Portuguese.id}`,
    payload: { cefrLevel: "A2", correctionMode: "after-every-reply" },
  });

  // Completed session for Learner 1 with legacy summaryNotes + lifecycle endReason + structured summary + vocabulary + review + observation/evidence
  const s1Res = await app.inject({
    method: "POST",
    url: "/api/sessions",
    payload: {
      learnerId: learner1.id,
      learningPathId: l1English.id,
      topic: "Ordering coffee",
      status: "active",
      summaryNotes: "Legacy summary note preserved",
    },
  });
  assert.equal(s1Res.statusCode, 201);
  const s1Created = (s1Res.json() as { data: PracticeSession }).data;
  const s1CompleteRes = await app.inject({
    method: "PATCH",
    url: `/api/sessions/${s1Created.id}`,
    payload: { status: "completed" },
  });
  assert.equal(s1CompleteRes.statusCode, 200);
  const session1 = (s1CompleteRes.json() as { data: PracticeSession }).data;

  // Structured session summary for session1
  const sumRes = await app.inject({
    method: "PUT",
    url: `/api/sessions/${session1.id}/summary`,
    payload: {
      summary: "Practiced polite ordering phrases.",
      strengths: "Clear pronunciation of menu items.",
      corrections: "Used 'I would like' instead of 'I want'.",
      nextSessionFocus: "Follow-up questions about ingredients.",
    },
  });
  assert.equal(sumRes.statusCode, 200);

  // Vocabulary item linked via sourceSessionId (verifies FK provenance + cascade!)
  const vocabRes = await app.inject({
    method: "POST",
    url: `/api/learners/${learner1.id}/paths/${l1English.id}/vocabulary`,
    payload: {
      term: "oat milk",
      meaning: "leche de avena",
      partOfSpeech: "noun",
      exampleSentence: "Could I have a latte with oat milk?",
      exampleTranslation: "¿Podría tomar un latte con leche de avena?",
      notes: "Common cafe request",
      sourceSessionId: session1.id,
    },
  });
  assert.equal(vocabRes.statusCode, 201);
  const vocab1 = (vocabRes.json() as { data: VocabularyItem }).data;

  // Submit a spaced-repetition review to create review state update + review event
  const reviewRes = await app.inject({
    method: "POST",
    url: `/api/learners/${learner1.id}/paths/${l1English.id}/vocabulary/${vocab1.id}/reviews`,
    payload: { rating: "good" },
  });
  assert.equal(reviewRes.statusCode, 201);

  // Seed learning observation + evidence linked to session1
  db.prepare(
    `INSERT INTO learning_observations (
       id, learning_path_id, kind, title, description, status, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "obs-export-1",
    l1English.id,
    "recurring_error",
    "Modal verb politeness",
    "Sometimes uses direct imperatives instead of 'Could I...'.",
    "active",
    "2026-12-20T09:00:00.000Z",
    "2026-12-20T09:00:00.000Z",
  );
  db.prepare(
    `INSERT INTO learning_observation_evidence (
       observation_id, session_id, learning_path_id, note, observed_at
     ) VALUES (?, ?, ?, ?, ?)`,
  ).run(
    "obs-export-1",
    session1.id,
    l1English.id,
    "Said 'Give me coffee' once before self-correcting.",
    "2026-12-20T09:05:00.000Z",
  );

  // Session 2 for Learner 2 (cancelled) + queued analysis job containing a secret transcript marker
  const s2Res = await app.inject({
    method: "POST",
    url: "/api/sessions",
    payload: {
      learnerId: learner2.id,
      learningPathId: l2Portuguese.id,
      topic: "Apresentações",
      status: "cancelled",
    },
  });
  assert.equal(s2Res.statusCode, 201);
  const session2 = (s2Res.json() as { data: PracticeSession }).data;

  const secretTranscriptMarker =
    "SECRET_TRANSCRIPT_MARKER_DO_NOT_EXPORT_987654321";
  db.prepare(
    `INSERT INTO session_learning_analysis_jobs (
       session_id, learning_path_id, status, transcript_payload,
       attempt_count, next_retry_at, lease_expires_at, expires_at,
       completed_at, error_code, created_at, updated_at
     ) VALUES (?, ?, 'queued', ?, 0, NULL, NULL, ?, NULL, NULL, ?, ?)`,
  ).run(
    session2.id,
    l2Portuguese.id,
    JSON.stringify([{ role: "user", text: secretTranscriptMarker }]),
    "2026-12-21T12:00:00.000Z",
    "2026-12-20T11:00:00.000Z",
    "2026-12-20T11:00:00.000Z",
  );

  return {
    learner1,
    learner2,
    l1English,
    l2Portuguese,
    session1,
    session2,
    vocab1,
    secretTranscriptMarker,
  };
}

test("GET /api/data/export exports an empty database cleanly with v1 metadata and download/no-cache headers", async () => {
  const db = openDatabase(":memory:");
  runMigrations(db);
  const fixedNow = new Date("2026-12-20T12:34:56.000Z");

  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    learningAnalysisProvider: null,
    nowProvider: () => fixedNow,
  });

  try {
    const res = await app.inject({
      method: "GET",
      url: "/api/data/export",
    });

    assert.equal(res.statusCode, 200);
    assert.equal(
      res.headers["content-type"],
      "application/json; charset=utf-8",
    );
    assert.equal(
      res.headers["content-disposition"],
      'attachment; filename="mypersonaltutor-export-2026-12-20.json"',
    );
    assert.equal(res.headers["cache-control"], "no-store");

    const exported = res.json() as LocalDataExport;
    assert.equal(exported.format, DATA_EXPORT_FORMAT);
    assert.equal(exported.formatVersion, DATA_EXPORT_FORMAT_VERSION);
    assert.equal(exported.exportedAt, "2026-12-20T12:34:56.000Z");
    assert.equal(Number.isNaN(Date.parse(exported.exportedAt)), false);

    assert.deepEqual(exported.data, {
      learners: [],
      learningPaths: [],
      practiceSessions: [],
      sessionSummaries: [],
      vocabularyItems: [],
      vocabularyReviewStates: [],
      vocabularyReviewEvents: [],
      learningObservations: [],
      learningObservationEvidence: [],
    });
  } finally {
    await app.close();
    closeDatabase(db);
  }
});

test("GET /api/data/export exports all 9 persistent collections across multiple learners deterministically and excludes analysis jobs and transcripts", async () => {
  const db = openDatabase(":memory:");
  runMigrations(db);
  const fixedNow = new Date("2026-12-20T15:00:00.000Z");

  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    learningAnalysisProvider: null,
    nowProvider: () => fixedNow,
  });

  try {
    const seeded = await seedRichMultiLearnerDatabase(app, db);

    const res1 = await app.inject({ method: "GET", url: "/api/data/export" });
    const res2 = await app.inject({ method: "GET", url: "/api/data/export" });

    assert.equal(res1.statusCode, 200);
    assert.equal(res2.statusCode, 200);

    // Deterministic ordering across repeated snapshots
    assert.equal(res1.body, res2.body);

    // Strict privacy boundary: queued transcript marker and operational queue never appear
    assert.equal(res1.body.includes(seeded.secretTranscriptMarker), false);
    assert.equal(res1.body.includes("transcriptPayload"), false);
    assert.equal(res1.body.includes("transcript_payload"), false);
    assert.equal(res1.body.includes("session_learning_analysis_jobs"), false);

    const exported = res1.json() as LocalDataExport;
    assert.equal(exported.format, DATA_EXPORT_FORMAT);
    assert.equal(exported.formatVersion, 1);
    assert.deepEqual(Object.keys(exported.data).sort(), [
      "learners",
      "learningObservationEvidence",
      "learningObservations",
      "learningPaths",
      "practiceSessions",
      "sessionSummaries",
      "vocabularyItems",
      "vocabularyReviewEvents",
      "vocabularyReviewStates",
    ]);

    // Multiple learners exported
    assert.equal(exported.data.learners.length, 2);
    assert.deepEqual(
      exported.data.learners.map((l) => l.id).sort(),
      [seeded.learner1.id, seeded.learner2.id].sort(),
    );

    // All 4 learning paths (2 per learner) exported with intact foreign keys
    assert.equal(exported.data.learningPaths.length, 4);

    // Sessions preserve historical snapshots, legacy summaryNotes, and lifecycle metadata
    assert.equal(exported.data.practiceSessions.length, 2);
    const exportedS1 = exported.data.practiceSessions.find(
      (s) => s.id === seeded.session1.id,
    )!;
    assert.equal(exportedS1.learnerId, seeded.learner1.id);
    assert.equal(exportedS1.learningPathId, seeded.l1English.id);
    assert.equal(exportedS1.targetLanguage, "English");
    assert.equal(exportedS1.supportLanguage, "Spanish");
    assert.equal(exportedS1.cefrLevel, "B1");
    assert.equal(exportedS1.correctionMode, "important-mistakes-only");
    assert.equal(exportedS1.summaryNotes, "Legacy summary note preserved");
    assert.equal(exportedS1.endReason, "normal_completion");
    assert.ok(typeof exportedS1.lastActivityAt === "string");

    // Structured session summary preserved
    assert.equal(exported.data.sessionSummaries.length, 1);
    assert.equal(exported.data.sessionSummaries[0]!.sessionId, seeded.session1.id);
    assert.equal(
      exported.data.sessionSummaries[0]!.summary,
      "Practiced polite ordering phrases.",
    );

    // Vocabulary item, review state, and review event preserved
    assert.equal(exported.data.vocabularyItems.length, 1);
    assert.equal(exported.data.vocabularyItems[0]!.id, seeded.vocab1.id);
    assert.equal(
      exported.data.vocabularyItems[0]!.sourceSessionId,
      seeded.session1.id,
    );
    assert.equal(exported.data.vocabularyReviewStates.length, 1);
    assert.equal(
      exported.data.vocabularyReviewStates[0]!.vocabularyItemId,
      seeded.vocab1.id,
    );
    assert.equal(exported.data.vocabularyReviewEvents.length, 1);
    assert.equal(
      exported.data.vocabularyReviewEvents[0]!.vocabularyItemId,
      seeded.vocab1.id,
    );
    assert.equal(exported.data.vocabularyReviewEvents[0]!.rating, "good");

    // Learning observation and evidence relationship preserved
    assert.equal(exported.data.learningObservations.length, 1);
    assert.equal(exported.data.learningObservations[0]!.id, "obs-export-1");
    assert.equal(exported.data.learningObservationEvidence.length, 1);
    assert.equal(
      exported.data.learningObservationEvidence[0]!.observationId,
      "obs-export-1",
    );
    assert.equal(
      exported.data.learningObservationEvidence[0]!.sessionId,
      seeded.session1.id,
    );
  } finally {
    await app.close();
    closeDatabase(db);
  }
});

test("DELETE /api/data validates confirmation, blocks active sessions with 409, cascades all learner tables cleanly, preserves schema_migrations, and supports reuse", async () => {
  const db = openDatabase(":memory:");
  runMigrations(db);
  const fixedNow = new Date("2026-12-20T16:00:00.000Z");

  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    learningAnalysisProvider: null,
    nowProvider: () => fixedNow,
  });

  try {
    const seeded = await seedRichMultiLearnerDatabase(app, db);
    const migrationsBefore = countTableRows(db, "schema_migrations");
    assert.equal(migrationsBefore, 9);

    // 1. Missing body / confirmation -> 400 without mutation
    const missingBodyRes = await app.inject({
      method: "DELETE",
      url: "/api/data",
    });
    assert.equal(missingBodyRes.statusCode, 400);
    assert.equal(countTableRows(db, "learner_profiles"), 2);

    const emptyObjRes = await app.inject({
      method: "DELETE",
      url: "/api/data",
      payload: {},
    });
    assert.equal(emptyObjRes.statusCode, 400);
    assert.equal(countTableRows(db, "learner_profiles"), 2);

    // 2. Incorrect confirmation phrases -> 400 without mutation
    for (const badPhrase of [
      "",
      "delete all data",
      "DELETE ALL DATA ",
      "DELETE",
    ]) {
      const badRes = await app.inject({
        method: "DELETE",
        url: "/api/data",
        payload: { confirmationText: badPhrase },
      });
      assert.equal(badRes.statusCode, 400);
      assert.equal(countTableRows(db, "learner_profiles"), 2);
    }

    // 3. Active practice session -> 409 Conflict without mutation
    const activeSessionRes = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId: seeded.learner1.id,
        learningPathId: seeded.l1English.id,
        topic: "Live session in progress",
        status: "active",
      },
    });
    assert.equal(activeSessionRes.statusCode, 201);
    const activeSession = (activeSessionRes.json() as { data: PracticeSession })
      .data;

    const activeBlockedRes = await app.inject({
      method: "DELETE",
      url: "/api/data",
      payload: { confirmationText: DELETE_ALL_DATA_CONFIRMATION_TEXT },
    });
    assert.equal(activeBlockedRes.statusCode, 409);
    assert.equal(activeBlockedRes.json().error.code, "CONFLICT");
    assert.match(activeBlockedRes.json().error.message, /active practice session/i);
    assert.equal(countTableRows(db, "learner_profiles"), 2);
    assert.equal(countTableRows(db, "session_learning_analysis_jobs"), 1);

    // End the active session so deletion is allowed
    const endRes = await app.inject({
      method: "PATCH",
      url: `/api/sessions/${activeSession.id}`,
      payload: { status: "completed" },
    });
    assert.equal(endRes.statusCode, 200);

    // 4. Valid deletion removes all learner profiles and cascades cleanly through all 10 tables
    const deleteRes = await app.inject({
      method: "DELETE",
      url: "/api/data",
      payload: { confirmationText: DELETE_ALL_DATA_CONFIRMATION_TEXT },
    });
    assert.equal(deleteRes.statusCode, 200);
    const deleteBody = (
      deleteRes.json() as { data: DeleteAllLocalDataResponse }
    ).data;
    assert.equal(deleteBody.deletedLearnerCount, 2);
    assert.equal(deleteBody.deletedAt, "2026-12-20T16:00:00.000Z");

    for (const tableName of LEARNER_TABLES) {
      assert.equal(
        countTableRows(db, tableName),
        0,
        `Expected ${tableName} to be empty after cascade delete`,
      );
    }

    // 5. PRAGMA foreign_key_check reports zero violations/orphans
    const fkViolations = db.pragma("foreign_key_check") as unknown[];
    assert.deepEqual(fkViolations, []);

    // 6. schema_migrations remains intact
    assert.equal(countTableRows(db, "schema_migrations"), migrationsBefore);

    // 7. Repeating deletion on an already empty database succeeds safely
    const repeatRes = await app.inject({
      method: "DELETE",
      url: "/api/data",
      payload: { confirmationText: DELETE_ALL_DATA_CONFIRMATION_TEXT },
    });
    assert.equal(repeatRes.statusCode, 200);
    const repeatBody = (
      repeatRes.json() as { data: DeleteAllLocalDataResponse }
    ).data;
    assert.equal(repeatBody.deletedLearnerCount, 0);

    // 8. Database remains healthy and ready for a new learner profile
    const readyRes = await app.inject({ method: "GET", url: "/api/ready" });
    assert.equal(readyRes.statusCode, 200);
    assert.equal(readyRes.json().status, "ready");

    const newLearnerRes = await app.inject({
      method: "POST",
      url: "/api/learners",
      payload: { displayName: "Fresh Learner", supportLanguage: "Spanish" },
    });
    assert.equal(newLearnerRes.statusCode, 201);
    const newLearner = (
      newLearnerRes.json() as { data: LearnerProfileWithPaths }
    ).data;
    assert.equal(newLearner.learningPaths.length, 2);
  } finally {
    await app.close();
    closeDatabase(db);
  }
});
