import assert from "node:assert/strict";
import http from "node:http";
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
import { LearningObservationRepository } from "../src/database/repositories/learning-observation.repository.js";
import { SessionAnalysisJobRepository } from "../src/database/repositories/session-analysis-job.repository.js";
import type { LearningAnalysisProposal } from "../src/modules/analysis/types.js";
import { SessionLearningAnalysisWorker } from "../src/modules/analysis/worker.js";
import { LocalDataMutationBarrier } from "../src/modules/data/mutation-barrier.js";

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

test("registerDatabase enforces PRAGMA foreign_keys = ON on injected databases so DELETE /api/data cascades cleanly", async () => {
  const db = openDatabase(":memory:");
  // Explicitly simulate an injected connection that starts with foreign keys disabled
  db.pragma("foreign_keys = OFF");
  const beforePragma = db.pragma("foreign_keys") as Array<{
    foreign_keys: number;
  }>;
  assert.equal(beforePragma[0]?.foreign_keys, 0);

  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    learningAnalysisProvider: null,
  });

  try {
    const afterPragma = db.pragma("foreign_keys") as Array<{
      foreign_keys: number;
    }>;
    assert.equal(afterPragma[0]?.foreign_keys, 1);

    await seedRichMultiLearnerDatabase(app, db);

    const deleteRes = await app.inject({
      method: "DELETE",
      url: "/api/data",
      payload: { confirmationText: DELETE_ALL_DATA_CONFIRMATION_TEXT },
    });
    assert.equal(deleteRes.statusCode, 200);

    for (const tableName of LEARNER_TABLES) {
      assert.equal(
        countTableRows(db, tableName),
        0,
        `Expected ${tableName} to be empty on injected database after cascade delete`,
      );
    }
    assert.deepEqual(db.pragma("foreign_key_check") as unknown[], []);
  } finally {
    await app.close();
    closeDatabase(db);
  }
});

test("DELETE /api/data racing with an already-claimed analysis job prevents recreating deleted records and avoids false completion logs", async () => {
  const db = openDatabase(":memory:");
  runMigrations(db);
  const fixedNow = new Date("2026-12-20T17:00:00.000Z");

  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    learningAnalysisProvider: null,
    nowProvider: () => fixedNow,
  });

  try {
    // 1. Seed a learner, configured English path, active session, and finalize it to enqueue an analysis job
    const learnerRes = await app.inject({
      method: "POST",
      url: "/api/learners",
      payload: { displayName: "Race Test Learner", supportLanguage: "Spanish" },
    });
    assert.equal(learnerRes.statusCode, 201);
    const learner = (learnerRes.json() as { data: LearnerProfileWithPaths })
      .data;
    const englishPath = learner.learningPaths.find(
      (p) => p.targetLanguage === "English",
    )!;
    await app.inject({
      method: "PATCH",
      url: `/api/learners/${learner.id}/paths/${englishPath.id}`,
      payload: { cefrLevel: "B1", correctionMode: "important-mistakes-only" },
    });

    const sessionRes = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId: learner.id,
        learningPathId: englishPath.id,
        topic: "Weekend plans",
        status: "active",
      },
    });
    assert.equal(sessionRes.statusCode, 201);
    const session = (sessionRes.json() as { data: PracticeSession }).data;

    const jobsRepo = new SessionAnalysisJobRepository(db, () => fixedNow);
    const observationsRepo = new LearningObservationRepository(
      db,
      () => fixedNow,
    );

    const finalized = jobsRepo.finalizeSessionAndEnqueue(session.id, {
      status: "completed",
      transcript: [
        { role: "assistant", text: "What are your plans for the weekend?" },
        { role: "user", text: "I go to visited my cousin yesterday." },
      ],
    });
    assert.equal(finalized.analysis.status, "queued");

    // 2. Start a worker that claims the job and pauses while the external provider is in flight
    let markClaimed!: () => void;
    const providerEntered = new Promise<void>((resolve) => {
      markClaimed = resolve;
    });
    let resolveProposal!: (proposal: LearningAnalysisProposal) => void;
    const providerResult = new Promise<LearningAnalysisProposal>((resolve) => {
      resolveProposal = resolve;
    });

    const logEntries: Array<{
      level: "info" | "warn" | "error";
      obj: unknown;
      msg: string;
    }> = [];
    const logger = {
      info: (obj: unknown, msg?: string) => {
        logEntries.push({ level: "info", obj, msg: msg ?? "" });
      },
      warn: (obj: unknown, msg?: string) => {
        logEntries.push({ level: "warn", obj, msg: msg ?? "" });
      },
      error: (obj: unknown, msg?: string) => {
        logEntries.push({ level: "error", obj, msg: msg ?? "" });
      },
    };
    const worker = new SessionLearningAnalysisWorker({
      jobs: jobsRepo,
      observations: observationsRepo,
      provider: {
        async analyzeSession() {
          markClaimed();
          return providerResult;
        },
      },
      logger: logger as never,
    });

    const workerPromise = worker.processNext();
    await providerEntered;

    // Confirm the job is currently claimed in 'processing' state
    const claimedJob = jobsRepo.findBySessionId(session.id);
    assert.ok(claimedJob);
    assert.equal(claimedJob.status, "processing");

    // 3. Delete all learner data BEFORE the provider resolves its proposal
    const deleteRes = await app.inject({
      method: "DELETE",
      url: "/api/data",
      payload: { confirmationText: DELETE_ALL_DATA_CONFIRMATION_TEXT },
    });
    assert.equal(deleteRes.statusCode, 200);
    assert.equal(deleteRes.json().data.deletedLearnerCount, 1);
    assert.equal(countTableRows(db, "session_learning_analysis_jobs"), 0);

    // 4. Now resolve the in-flight provider with a valid non-empty proposal
    resolveProposal({
      newObservations: [
        {
          kind: "recurring_error",
          title: "Past tense verb formation",
          description: "Mixed present and past forms in a single clause.",
          evidenceNote: "Said 'I go to visited my cousin yesterday'.",
        },
      ],
      evidenceForExistingObservations: [],
    });

    const processed = await workerPromise;
    assert.equal(processed, true);

    // 5. No observations, evidence, jobs, or learner records may be recreated
    for (const tableName of LEARNER_TABLES) {
      assert.equal(
        countTableRows(db, tableName),
        0,
        `Expected ${tableName} to remain empty after racing worker resolved`,
      );
    }
    assert.deepEqual(db.pragma("foreign_key_check") as unknown[], []);

    // 6. Operational logs must NOT claim a successful completion/persistence
    const completedLogs = logEntries.filter((entry) =>
      entry.msg.includes("Completed post-session learning analysis job"),
    );
    assert.equal(completedLogs.length, 0);

    const skippedLogs = logEntries.filter(
      (entry) =>
        entry.level === "info" &&
        entry.msg.includes("Skipped persisting post-session learning analysis"),
    );
    assert.equal(skippedLogs.length, 1);
    assert.equal(
      (skippedLogs[0]!.obj as { applied?: boolean }).applied,
      false,
    );
  } finally {
    await app.close();
    closeDatabase(db);
  }
});

test("backend LocalDataMutationBarrier rejects DELETE /api/data during in-flight writes, blocks all learner-owned mutation routes during deletion, and releases leases cleanly on errors", async () => {
  const db = openDatabase(":memory:");
  runMigrations(db);
  const barrier = new LocalDataMutationBarrier();

  let pauseNextCreateLearner = false;
  let createLearnerEntered!: () => void;
  let releaseCreateLearner!: () => void;
  const createLearnerEnteredPromise = new Promise<void>((resolve) => {
    createLearnerEntered = resolve;
  });
  const createLearnerReleasePromise = new Promise<void>((resolve) => {
    releaseCreateLearner = resolve;
  });

  let pauseNextDeleteAll = false;
  let deleteAllEntered!: () => void;
  let releaseDeleteAll!: () => void;
  const deleteAllEnteredPromise = new Promise<void>((resolve) => {
    deleteAllEntered = resolve;
  });
  const deleteAllReleasePromise = new Promise<void>((resolve) => {
    releaseDeleteAll = resolve;
  });

  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    learningAnalysisProvider: null,
    dataMutationBarrier: barrier,
  });

  app.addHook("preHandler", async (request) => {
    if (
      pauseNextCreateLearner &&
      request.method === "POST" &&
      request.routeOptions.url === "/api/learners"
    ) {
      pauseNextCreateLearner = false;
      createLearnerEntered();
      await createLearnerReleasePromise;
    }
    if (
      pauseNextDeleteAll &&
      request.method === "DELETE" &&
      request.routeOptions.url === "/api/data"
    ) {
      pauseNextDeleteAll = false;
      deleteAllEntered();
      await deleteAllReleasePromise;
    }
  });

  try {
    const seeded = await seedRichMultiLearnerDatabase(app, db);
    assert.equal(barrier.activeMutations, 0);
    assert.equal(barrier.isDeleting, false);

    // 1. Start POST /api/learners and pause it while its barrier lease is held
    pauseNextCreateLearner = true;
    const inFlightLearnerPromise = app.inject({
      method: "POST",
      url: "/api/learners",
      payload: { displayName: "Concurrent Learner", supportLanguage: "Spanish" },
    });
    await createLearnerEnteredPromise;

    assert.equal(barrier.activeMutations, 1);
    assert.equal(barrier.isDeleting, false);

    // Concurrent DELETE /api/data MUST be rejected with 409 Conflict without mutating DB
    const blockedDeleteRes = await app.inject({
      method: "DELETE",
      url: "/api/data",
      payload: { confirmationText: DELETE_ALL_DATA_CONFIRMATION_TEXT },
    });
    assert.equal(blockedDeleteRes.statusCode, 409);
    assert.equal(blockedDeleteRes.json().error.code, "CONFLICT");
    assert.match(
      blockedDeleteRes.json().error.message,
      /save or update is in progress/i,
    );
    assert.equal(barrier.activeMutations, 1);
    assert.equal(barrier.isDeleting, false);
    assert.equal(countTableRows(db, "learner_profiles"), 2);

    // Release POST /api/learners -> succeeds and releases mutation lease
    releaseCreateLearner();
    const createdLearnerRes = await inFlightLearnerPromise;
    assert.equal(createdLearnerRes.statusCode, 201);
    assert.equal(barrier.activeMutations, 0);
    assert.equal(countTableRows(db, "learner_profiles"), 3);

    // 2. Start DELETE /api/data and pause it while its exclusive deletion lease is held
    pauseNextDeleteAll = true;
    const inFlightDeletePromise = app.inject({
      method: "DELETE",
      url: "/api/data",
      payload: { confirmationText: DELETE_ALL_DATA_CONFIRMATION_TEXT },
    });
    await deleteAllEnteredPromise;

    assert.equal(barrier.isDeleting, true);
    assert.equal(barrier.activeMutations, 0);

    // Every learner-owned mutation route + duplicate DELETE /api/data MUST be rejected with 409
    const racingRequests: Array<{
      label: string;
      inject: Parameters<typeof app.inject>[0];
    }> = [
      {
        label: "POST /api/learners",
        inject: {
          method: "POST",
          url: "/api/learners",
          payload: { displayName: "Sneaky Learner", supportLanguage: "Spanish" },
        },
      },
      {
        label: "PATCH /api/learners/:id",
        inject: {
          method: "PATCH",
          url: `/api/learners/${seeded.learner1.id}`,
          payload: { displayName: "Updated During Delete" },
        },
      },
      {
        label: "DELETE /api/learners/:id",
        inject: {
          method: "DELETE",
          url: `/api/learners/${seeded.learner1.id}`,
        },
      },
      {
        label: "PATCH /api/learners/:learnerId/paths/:pathId",
        inject: {
          method: "PATCH",
          url: `/api/learners/${seeded.learner1.id}/paths/${seeded.l1English.id}`,
          payload: { cefrLevel: "B2", correctionMode: "end-of-session" },
        },
      },
      {
        label: "POST /api/sessions",
        inject: {
          method: "POST",
          url: "/api/sessions",
          payload: {
            learnerId: seeded.learner1.id,
            learningPathId: seeded.l1English.id,
            topic: "Racing session",
            status: "active",
          },
        },
      },
      {
        label: "PATCH /api/sessions/:id",
        inject: {
          method: "PATCH",
          url: `/api/sessions/${seeded.session1.id}`,
          payload: { status: "completed" },
        },
      },
      {
        label: "POST /api/sessions/:id/heartbeat",
        inject: {
          method: "POST",
          url: `/api/sessions/${seeded.session1.id}/heartbeat`,
        },
      },
      {
        label: "PUT /api/sessions/:id/summary",
        inject: {
          method: "PUT",
          url: `/api/sessions/${seeded.session1.id}/summary`,
          payload: {
            summary: "Racing summary",
            strengths: "",
            corrections: "",
            nextSessionFocus: "",
          },
        },
      },
      {
        label: "POST /api/sessions/:id/finalize",
        inject: {
          method: "POST",
          url: `/api/sessions/${seeded.session1.id}/finalize`,
          payload: { status: "completed", transcript: [] },
        },
      },
      {
        label: "DELETE /api/sessions/:id",
        inject: {
          method: "DELETE",
          url: `/api/sessions/${seeded.session1.id}`,
        },
      },
      {
        label: "POST /api/learners/:learnerId/paths/:pathId/vocabulary",
        inject: {
          method: "POST",
          url: `/api/learners/${seeded.learner1.id}/paths/${seeded.l1English.id}/vocabulary`,
          payload: { term: "racing term", meaning: "racing meaning" },
        },
      },
      {
        label: "PATCH /api/learners/:learnerId/paths/:pathId/vocabulary/:itemId",
        inject: {
          method: "PATCH",
          url: `/api/learners/${seeded.learner1.id}/paths/${seeded.l1English.id}/vocabulary/${seeded.vocab1.id}`,
          payload: { status: "archived" },
        },
      },
      {
        label: "DELETE /api/learners/:learnerId/paths/:pathId/vocabulary/:itemId",
        inject: {
          method: "DELETE",
          url: `/api/learners/${seeded.learner1.id}/paths/${seeded.l1English.id}/vocabulary/${seeded.vocab1.id}`,
        },
      },
      {
        label:
          "POST /api/learners/:learnerId/paths/:pathId/vocabulary/:itemId/reviews",
        inject: {
          method: "POST",
          url: `/api/learners/${seeded.learner1.id}/paths/${seeded.l1English.id}/vocabulary/${seeded.vocab1.id}/reviews`,
          payload: { rating: "good" },
        },
      },
      {
        label:
          "PATCH /api/learners/:learnerId/paths/:pathId/observations/:observationId",
        inject: {
          method: "PATCH",
          url: `/api/learners/${seeded.learner1.id}/paths/${seeded.l1English.id}/observations/obs-export-1`,
          payload: { status: "resolved" },
        },
      },
      {
        label:
          "DELETE /api/learners/:learnerId/paths/:pathId/observations/:observationId",
        inject: {
          method: "DELETE",
          url: `/api/learners/${seeded.learner1.id}/paths/${seeded.l1English.id}/observations/obs-export-1`,
        },
      },
      {
        label: "POST /api/realtime/client-secret",
        inject: {
          method: "POST",
          url: "/api/realtime/client-secret",
          headers: { origin: "http://127.0.0.1:5173" },
          payload: {
            learnerId: seeded.learner1.id,
            learningPathId: seeded.l1English.id,
          },
        },
      },
      {
        label: "Concurrent DELETE /api/data",
        inject: {
          method: "DELETE",
          url: "/api/data",
          payload: { confirmationText: DELETE_ALL_DATA_CONFIRMATION_TEXT },
        },
      },
    ];

    for (const racing of racingRequests) {
      const res = await app.inject(racing.inject);
      assert.equal(
        res.statusCode,
        409,
        `Expected ${racing.label} to be rejected with 409 during active deletion`,
      );
      assert.equal(res.json().error.code, "CONFLICT", racing.label);
    }

    // Release DELETE /api/data -> succeeds and leaves every learner table empty
    releaseDeleteAll();
    const deleteRes = await inFlightDeletePromise;
    assert.equal(deleteRes.statusCode, 200);
    assert.equal(deleteRes.json().data.deletedLearnerCount, 3);
    assert.equal(barrier.isDeleting, false);
    assert.equal(barrier.activeMutations, 0);

    for (const tableName of LEARNER_TABLES) {
      assert.equal(
        countTableRows(db, tableName),
        0,
        `Expected ${tableName} to be empty after barrier-protected deletion`,
      );
    }
    assert.deepEqual(db.pragma("foreign_key_check") as unknown[], []);

    // 3. Error paths (validation 400, invalid JSON 400, not-found 404, invalid delete 400) release leases with zero leaks
    const badJsonRes = await app.inject({
      method: "POST",
      url: "/api/learners",
      headers: { "content-type": "application/json" },
      payload: "{not-valid-json",
    });
    assert.equal(badJsonRes.statusCode, 400);
    assert.equal(barrier.activeMutations, 0);

    const validationFailRes = await app.inject({
      method: "POST",
      url: "/api/learners",
      payload: { displayName: "", supportLanguage: "" },
    });
    assert.equal(validationFailRes.statusCode, 400);
    assert.equal(barrier.activeMutations, 0);

    const notFoundRes = await app.inject({
      method: "DELETE",
      url: "/api/learners/00000000-0000-4000-8000-000000000099",
    });
    assert.equal(notFoundRes.statusCode, 404);
    assert.equal(barrier.activeMutations, 0);

    const badDeleteRes = await app.inject({
      method: "DELETE",
      url: "/api/data",
      payload: { confirmationText: "WRONG" },
    });
    assert.equal(badDeleteRes.statusCode, 400);
    assert.equal(barrier.isDeleting, false);

    // Subsequent normal learner creation succeeds cleanly
    const postDeleteCreate = await app.inject({
      method: "POST",
      url: "/api/learners",
      payload: { displayName: "After Barrier", supportLanguage: "Spanish" },
    });
    assert.equal(postDeleteCreate.statusCode, 201);
    assert.equal(barrier.activeMutations, 0);
  } finally {
    await app.close();
    closeDatabase(db);
  }
});

test("backend LocalDataMutationBarrier protects real concurrent HTTP body-streaming races and releases leases on client socket abort", async () => {
  const db = openDatabase(":memory:");
  runMigrations(db);
  const barrier = new LocalDataMutationBarrier();

  let onRequestSawMutation: (() => void) | null = null;
  let onRequestSawDeletion: (() => void) | null = null;

  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    learningAnalysisProvider: null,
    dataMutationBarrier: barrier,
  });

  app.addHook("onRequest", async (request) => {
    if (
      request.method === "POST" &&
      request.routeOptions.url === "/api/learners" &&
      onRequestSawMutation
    ) {
      const notify = onRequestSawMutation;
      onRequestSawMutation = null;
      notify();
    }
    if (
      request.method === "DELETE" &&
      request.routeOptions.url === "/api/data" &&
      onRequestSawDeletion
    ) {
      const notify = onRequestSawDeletion;
      onRequestSawDeletion = null;
      notify();
    }
  });

  const sendSimpleHttp = (
    port: number,
    method: string,
    path: string,
    body?: string,
  ): Promise<{ statusCode: number; body: string }> =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          method,
          path,
          headers:
            body !== undefined
              ? {
                  "content-type": "application/json",
                  "content-length": Buffer.byteLength(body),
                }
              : {},
        },
        (res) => {
          let data = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            data += chunk;
          });
          res.on("end", () => {
            resolve({ statusCode: res.statusCode ?? 0, body: data });
          });
        },
      );
      req.on("error", reject);
      if (body !== undefined) {
        req.write(body);
      }
      req.end();
    });

  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address === "object");
  const { port } = address;

  try {
    // Scenario A: Real HTTP POST /api/learners streams its JSON body slowly while DELETE /api/data arrives
    const mutationEntered = new Promise<void>((resolve) => {
      onRequestSawMutation = resolve;
    });
    const slowCreateResponse = new Promise<{ statusCode: number; body: string }>(
      (resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port,
            method: "POST",
            path: "/api/learners",
            headers: {
              "content-type": "application/json",
              "transfer-encoding": "chunked",
            },
          },
          (res) => {
            let data = "";
            res.setEncoding("utf8");
            res.on("data", (chunk) => {
              data += chunk;
            });
            res.on("end", () => {
              resolve({ statusCode: res.statusCode ?? 0, body: data });
            });
          },
        );
        req.on("error", reject);
        req.write('{"displayName":"Slow Stream');

        void mutationEntered.then(async () => {
          assert.equal(barrier.activeMutations, 1);
          // Concurrent DELETE /api/data from another tab/client MUST get 409 Conflict
          const racingDelete = await sendSimpleHttp(
            port,
            "DELETE",
            "/api/data",
            JSON.stringify({
              confirmationText: DELETE_ALL_DATA_CONFIRMATION_TEXT,
            }),
          );
          assert.equal(racingDelete.statusCode, 409);
          assert.equal(JSON.parse(racingDelete.body).error.code, "CONFLICT");

          // Finish streaming POST /api/learners
          req.end('","supportLanguage":"Spanish"}');
        });
      },
    );

    const createdRes = await slowCreateResponse;
    assert.equal(createdRes.statusCode, 201);
    assert.equal(barrier.activeMutations, 0);
    assert.equal(countTableRows(db, "learner_profiles"), 1);

    // Scenario B: Real HTTP DELETE /api/data streams its body slowly while POST /api/learners arrives
    const deletionEntered = new Promise<void>((resolve) => {
      onRequestSawDeletion = resolve;
    });
    const slowDeleteResponse = new Promise<{ statusCode: number; body: string }>(
      (resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port,
            method: "DELETE",
            path: "/api/data",
            headers: {
              "content-type": "application/json",
              "transfer-encoding": "chunked",
            },
          },
          (res) => {
            let data = "";
            res.setEncoding("utf8");
            res.on("data", (chunk) => {
              data += chunk;
            });
            res.on("end", () => {
              resolve({ statusCode: res.statusCode ?? 0, body: data });
            });
          },
        );
        req.on("error", reject);
        req.write('{"confirmationText":');

        void deletionEntered.then(async () => {
          assert.equal(barrier.isDeleting, true);
          // Concurrent POST /api/learners from another tab/client MUST get 409 Conflict
          const racingCreate = await sendSimpleHttp(
            port,
            "POST",
            "/api/learners",
            JSON.stringify({
              displayName: "Post-Delete Intruder",
              supportLanguage: "Spanish",
            }),
          );
          assert.equal(racingCreate.statusCode, 409);
          assert.equal(JSON.parse(racingCreate.body).error.code, "CONFLICT");

          // Finish streaming DELETE /api/data
          req.end(`"${DELETE_ALL_DATA_CONFIRMATION_TEXT}"}`);
        });
      },
    );

    const deletedRes = await slowDeleteResponse;
    assert.equal(deletedRes.statusCode, 200);
    assert.equal(JSON.parse(deletedRes.body).data.deletedLearnerCount, 1);
    assert.equal(barrier.isDeleting, false);
    assert.equal(barrier.activeMutations, 0);
    assert.equal(countTableRows(db, "learner_profiles"), 0);

    // Scenario C: Aborted client socket mid-body releases mutation lease cleanly via onRequestAbort
    const abortMutationEntered = new Promise<void>((resolve) => {
      onRequestSawMutation = resolve;
    });
    const abortedReq = http.request({
      host: "127.0.0.1",
      port,
      method: "POST",
      path: "/api/learners",
      headers: {
        "content-type": "application/json",
        "transfer-encoding": "chunked",
      },
    });
    abortedReq.on("error", () => {
      // Expected on local destroy
    });
    abortedReq.write('{"displayName":"Aborted');
    await abortMutationEntered;
    assert.equal(barrier.activeMutations, 1);

    abortedReq.destroy();

    // Poll briefly until Fastify processes socket close and fires onRequestAbort
    const deadline = Date.now() + 2000;
    while (barrier.activeMutations > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(barrier.activeMutations, 0);

    // Deletion succeeds immediately after aborted write's lease is released
    const afterAbortDelete = await sendSimpleHttp(
      port,
      "DELETE",
      "/api/data",
      JSON.stringify({ confirmationText: DELETE_ALL_DATA_CONFIRMATION_TEXT }),
    );
    assert.equal(afterAbortDelete.statusCode, 200);
    assert.equal(barrier.isDeleting, false);
  } finally {
    await app.close();
    closeDatabase(db);
  }
});

