import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import type {
  LearningIntelligenceSnapshot,
  LearningPath,
} from "@mypersonaltutor/shared";
import { buildApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { openDatabase } from "../src/database/connection.js";
import { runMigrations } from "../src/database/migrations/index.js";
import { LearnerProfileRepository } from "../src/database/repositories/learner-profile.repository.js";
import { LearningIntelligenceRepository } from "../src/database/repositories/learning-intelligence.repository.js";
import { LearningObservationRepository } from "../src/database/repositories/learning-observation.repository.js";
import { LearningPathRepository } from "../src/database/repositories/learning-path.repository.js";
import { PracticeSessionRepository } from "../src/database/repositories/practice-session.repository.js";
import { VocabularyReviewRepository } from "../src/database/repositories/vocabulary-review.repository.js";
import { VocabularyRepository } from "../src/database/repositories/vocabulary.repository.js";
import {
  LocalDataMutationBarrier,
  registerLocalDataMutationBarrier,
} from "../src/modules/data/mutation-barrier.js";
import {
  buildTutorLearningContext,
  LEARNING_INTELLIGENCE_LIMITS,
  LearningIntelligenceService,
} from "../src/modules/intelligence/service.js";

function createTestEnv() {
  return parseEnv({
    NODE_ENV: "test",
    APP_ORIGIN: "http://127.0.0.1:5173",
  });
}

function createDirectServiceHarness(initialDate = new Date("2026-12-20T12:00:00.000Z")) {
  let currentTime = new Date(initialDate.getTime());
  const nowProvider = () => new Date(currentTime.getTime());
  const setNow = (iso: string) => {
    currentTime = new Date(iso);
  };

  const db = openDatabase(":memory:");
  runMigrations(db);

  const learners = new LearnerProfileRepository(db);
  const learningPaths = new LearningPathRepository(db);
  const sessions = new PracticeSessionRepository(db, nowProvider);
  const observations = new LearningObservationRepository(db, nowProvider);
  const vocabulary = new VocabularyRepository(db, nowProvider);
  const reviews = new VocabularyReviewRepository(db, nowProvider);
  const intelligenceRepo = new LearningIntelligenceRepository(db);
  const service = new LearningIntelligenceService({
    learners,
    learningPaths,
    intelligence: intelligenceRepo,
    nowProvider,
  });

  return {
    db,
    learners,
    learningPaths,
    sessions,
    observations,
    vocabulary,
    reviews,
    service,
    setNow,
  };
}

test("LearningIntelligenceService returns valid empty snapshot and null tutor context when no observations or vocabulary exist", () => {
  const h = createDirectServiceHarness();
  try {
    const created = h.learners.createWithInitialPaths({
      displayName: "Mateo",
      supportLanguage: "Spanish",
    });
    const englishPath = created.learningPaths.find(
      (p) => p.targetLanguage === "English",
    )!;

    const snapshot = h.service.getForLearnerPath(created.id, englishPath.id);
    assert.equal(snapshot.learnerId, created.id);
    assert.equal(snapshot.learningPathId, englishPath.id);
    assert.equal(snapshot.targetLanguage, "English");
    assert.equal(snapshot.generatedAt, "2026-12-20T12:00:00.000Z");
    assert.deepEqual(snapshot.vocabulary, {
      activeCount: 0,
      dueCount: 0,
      cardStates: { new: 0, learning: 0, review: 0, relearning: 0 },
      recentReviews: {
        windowDays: 30,
        total: 0,
        ratings: { again: 0, hard: 0, good: 0, easy: 0 },
        difficultCount: 0,
        difficultRatio: null,
      },
    });
    assert.deepEqual(snapshot.dueVocabularySample, []);
    assert.deepEqual(snapshot.observations, {
      recurringErrors: [],
      demonstratedStrengths: [],
      learningStrategies: [],
    });
    assert.deepEqual(snapshot.recommendations, []);
    assert.equal(buildTutorLearningContext(snapshot), null);
    assert.equal(
      h.service.getTutorContextForPath(created.id, englishPath.id),
      null,
    );
  } finally {
    h.db.close();
  }
});

test("LearningIntelligenceService orders active observations deterministically, excludes resolved/archived, bounds lengths, and builds recommendations", () => {
  const h = createDirectServiceHarness(new Date("2026-12-20T12:00:00.000Z"));
  try {
    const created = h.learners.createWithInitialPaths({
      displayName: "Mateo",
      supportLanguage: "Spanish",
    });
    const englishPath = created.learningPaths.find(
      (p) => p.targetLanguage === "English",
    )!;
    h.learningPaths.updateForLearner(created.id, englishPath.id, {
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });

    // Create 3 completed sessions for evidence links
    const s1 = h.sessions.create({
      learnerId: created.id,
      learningPathId: englishPath.id,
      topic: "Cafe",
      status: "completed",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });
    const s2 = h.sessions.create({
      learnerId: created.id,
      learningPathId: englishPath.id,
      topic: "Travel",
      status: "completed",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });
    const s3 = h.sessions.create({
      learnerId: created.id,
      learningPathId: englishPath.id,
      topic: "Work",
      status: "completed",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });

    // 4 active recurring errors (should be bounded to top 3 by evidenceCount DESC, updatedAt DESC)
    h.setNow("2026-12-10T10:00:00.000Z");
    const errLow = h.observations.create({
      learningPathId: englishPath.id,
      kind: "recurring_error",
      title: "Older low-evidence error",
      description: "Low evidence error.",
    });
    h.setNow("2026-12-12T10:00:00.000Z");
    const errMid = h.observations.create({
      learningPathId: englishPath.id,
      kind: "recurring_error",
      title: "Preposition confusion",
      description: "Confuses in/on/at for dates and times.",
    });
    h.observations.addEvidenceForObservation(englishPath.id, errMid.id, {
      sessionId: s1.id,
      note: "PRIVATE_EVIDENCE_NOTE_DO_NOT_EXPOSE",
    });

    h.setNow("2026-12-15T10:00:00.000Z");
    const longDesc = `Past tense irregular verbs\n\t${"x".repeat(320)}`;
    const errTop = h.observations.create({
      learningPathId: englishPath.id,
      kind: "recurring_error",
      title: "Irregular past tense verbs",
      description: longDesc,
    });
    h.observations.addEvidenceForObservation(englishPath.id, errTop.id, {
      sessionId: s1.id,
      note: "Said goed instead of went",
    });
    h.observations.addEvidenceForObservation(englishPath.id, errTop.id, {
      sessionId: s2.id,
      note: "Said buyed instead of bought",
    });
    h.observations.addEvidenceForObservation(englishPath.id, errTop.id, {
      sessionId: s3.id,
      note: "Said taked instead of took",
    });

    h.setNow("2026-12-16T10:00:00.000Z");
    const errOneRecent = h.observations.create({
      learningPathId: englishPath.id,
      kind: "recurring_error",
      title: "Article omission",
      description: "Drops 'the' before specific nouns.",
    });
    h.observations.addEvidenceForObservation(englishPath.id, errOneRecent.id, {
      sessionId: s2.id,
      note: "Dropped article",
    });

    // Resolved & archived errors must NEVER appear
    const errResolved = h.observations.create({
      learningPathId: englishPath.id,
      kind: "recurring_error",
      title: "RESOLVED_ERROR_MUST_NOT_APPEAR",
      description: "Should be excluded.",
    });
    h.observations.updateForPath(englishPath.id, errResolved.id, {
      status: "resolved",
    });

    const errArchived = h.observations.create({
      learningPathId: englishPath.id,
      kind: "recurring_error",
      title: "ARCHIVED_ERROR_MUST_NOT_APPEAR",
      description: "Should be excluded.",
    });
    h.observations.updateForPath(englishPath.id, errArchived.id, {
      status: "archived",
    });

    // Active demonstrated strength + archived strength
    const strength = h.observations.create({
      learningPathId: englishPath.id,
      kind: "demonstrated_strength",
      title: "Clear storytelling structure",
      description: "Connects everyday events clearly in sequence.",
    });
    h.observations.addEvidenceForObservation(englishPath.id, strength.id, {
      sessionId: s1.id,
      note: "Great story",
    });
    h.observations.addEvidenceForObservation(englishPath.id, strength.id, {
      sessionId: s2.id,
      note: "Consistent flow",
    });

    const archivedStrength = h.observations.create({
      learningPathId: englishPath.id,
      kind: "demonstrated_strength",
      title: "ARCHIVED_STRENGTH_MUST_NOT_APPEAR",
      description: "Excluded",
    });
    h.observations.updateForPath(englishPath.id, archivedStrength.id, {
      status: "archived",
    });

    // Active learning strategy (influences tutor style without creating noisy rec)
    h.observations.create({
      learningPathId: englishPath.id,
      kind: "learning_strategy",
      title: "Short concrete examples first",
      description: "Responds well when given a short model phrase before retrying.",
    });

    h.setNow("2026-12-20T12:00:00.000Z");
    const snapshot = h.service.getForLearnerPath(created.id, englishPath.id);

    // Bounded to 3 recurring errors, ordered by evidenceCount DESC, updatedAt DESC
    assert.equal(
      snapshot.observations.recurringErrors.length,
      LEARNING_INTELLIGENCE_LIMITS.maxObservationsPerKind,
    );
    assert.deepEqual(
      snapshot.observations.recurringErrors.map((o) => o.id),
      [errTop.id, errOneRecent.id, errMid.id],
    );
    assert.equal(
      snapshot.observations.recurringErrors.some((o) => o.id === errLow.id),
      false,
    );

    // Bounded description length and control characters collapsed
    const topObs = snapshot.observations.recurringErrors[0]!;
    assert.ok(
      topObs.description.length <=
        LEARNING_INTELLIGENCE_LIMITS.maxObservationDescriptionLength,
    );
    assert.equal(topObs.description.includes("\n"), false);
    assert.equal(topObs.description.includes("\t"), false);
    assert.equal(topObs.evidenceCount, 3);

    // Strengths & strategies exclude archived
    assert.equal(snapshot.observations.demonstratedStrengths.length, 1);
    assert.equal(snapshot.observations.demonstratedStrengths[0]!.id, strength.id);
    assert.equal(snapshot.observations.learningStrategies.length, 1);

    // Evidence notes and resolved/archived records never appear anywhere in snapshot
    const serialized = JSON.stringify(snapshot);
    assert.equal(serialized.includes("PRIVATE_EVIDENCE_NOTE_DO_NOT_EXPOSE"), false);
    assert.equal(serialized.includes("RESOLVED_ERROR_MUST_NOT_APPEAR"), false);
    assert.equal(serialized.includes("ARCHIVED_ERROR_MUST_NOT_APPEAR"), false);
    assert.equal(serialized.includes("ARCHIVED_STRENGTH_MUST_NOT_APPEAR"), false);

    // Deterministic recommendation ordering and stable IDs
    assert.deepEqual(
      snapshot.recommendations.map((r) => r.id),
      [
        `rec:recurring_error_practice:${errTop.id}`,
        `rec:strength_extension:${strength.id}`,
        `rec:recurring_error_practice:${errOneRecent.id}`,
      ],
    );

    // Tutor context uses same source, omits evidenceCount/IDs/timestamps
    const tutorContext = buildTutorLearningContext(snapshot)!;
    assert.ok(tutorContext !== null);
    assert.equal(tutorContext.recurringErrors.length, 3);
    assert.equal(tutorContext.demonstratedStrengths.length, 1);
    assert.equal(tutorContext.learningStrategies.length, 1);
    assert.equal(tutorContext.dueVocabulary.length, 0);
    assert.equal(tutorContext.suggestedFocus.length, 3);
    const tutorJson = JSON.stringify(tutorContext);
    assert.equal(tutorJson.includes("evidenceCount"), false);
    assert.equal(tutorJson.includes(errTop.id), false);
    assert.equal(tutorJson.includes("PRIVATE_EVIDENCE_NOTE_DO_NOT_EXPOSE"), false);
  } finally {
    h.db.close();
  }
});

test("LearningIntelligenceService aggregates all card states, 30-day review window boundaries, threshold boundaries, archived exclusion, and due prioritization", () => {
  const h = createDirectServiceHarness(new Date("2026-11-01T12:00:00.000Z"));
  try {
    const created = h.learners.createWithInitialPaths({
      displayName: "Mateo",
      supportLanguage: "Spanish",
    });
    const englishPath = created.learningPaths.find(
      (p) => p.targetLanguage === "English",
    )!;

    // Create 6 active items + 1 archived item with notes/examples that must NOT leak
    const vNew = h.vocabulary.create({
      learningPathId: englishPath.id,
      term: "alpha",
      meaning: "primero",
      partOfSpeech: "noun",
      exampleSentence: "SENSITIVE_EXAMPLE_SENTENCE",
      notes: "SENSITIVE_PRIVATE_NOTE",
    });
    const vLearning = h.vocabulary.create({
      learningPathId: englishPath.id,
      term: "bravo",
      meaning: "valiente",
      partOfSpeech: "adjective",
    });
    const vReviewDue = h.vocabulary.create({
      learningPathId: englishPath.id,
      term: "charlie",
      meaning: "tercero",
      partOfSpeech: "noun",
    });
    const vRelearning = h.vocabulary.create({
      learningPathId: englishPath.id,
      term: "delta",
      meaning: "cambio",
      partOfSpeech: "verb",
    });
    const vNotDue = h.vocabulary.create({
      learningPathId: englishPath.id,
      term: "echo",
      meaning: "eco",
      partOfSpeech: "noun",
    });
    const vExtraDue = h.vocabulary.create({
      learningPathId: englishPath.id,
      term: "foxtrot",
      meaning: "baile",
    });
    const vArchived = h.vocabulary.create({
      learningPathId: englishPath.id,
      term: "archived_secret_term",
      meaning: "archivado",
    });

    // Review vArchived BEFORE archiving so it has events — archived items' events must be excluded!
    h.setNow("2026-12-15T12:00:00.000Z");
    h.reviews.submitReviewForPath(englishPath.id, vArchived.id, "again");
    h.vocabulary.updateForPath(englishPath.id, vArchived.id, {
      status: "archived",
    });

    // Put items into distinct states & timestamps around a 30-day window ending 2026-12-20T12:00:00.000Z
    // Window start = 2026-11-20T12:00:00.000Z

    // Event OUTSIDE window (30 days + 1ms ago) -> must be excluded from 30d recentReviews
    h.setNow("2026-11-20T11:59:59.999Z");
    h.reviews.submitReviewForPath(englishPath.id, vLearning.id, "again"); // learning, due in 10m

    // Event AT EXACT window start (2026-11-20T12:00:00.000Z) -> must be INCLUDED
    h.setNow("2026-11-20T12:00:00.000Z");
    h.reviews.submitReviewForPath(englishPath.id, vReviewDue.id, "good"); // review, due in 1d

    // Promote vRelearning to review, then lapse it with 'again' -> relearning (lapses=1)
    h.setNow("2026-11-25T12:00:00.000Z");
    h.reviews.submitReviewForPath(englishPath.id, vRelearning.id, "good"); // review, due Nov 26
    h.setNow("2026-12-10T12:00:00.000Z");
    h.reviews.submitReviewForPath(englishPath.id, vRelearning.id, "again"); // relearning, lapses=1, due in 10m

    // Review vNotDue with 'easy' on Dec 19 -> review, due in 4 days (Dec 23 -> NOT due on Dec 20)
    h.setNow("2026-12-19T12:00:00.000Z");
    h.reviews.submitReviewForPath(englishPath.id, vNotDue.id, "easy");

    // Currently we have 4 events inside the 30-day window (1 good, 1 good, 1 again, 1 easy):
    // Below threshold of 5 -> difficultRatio MUST be null!
    h.setNow("2026-12-20T12:00:00.000Z");
    const belowThreshold = h.service.getForLearnerPath(created.id, englishPath.id);
    assert.equal(belowThreshold.vocabulary.activeCount, 6);
    assert.equal(belowThreshold.vocabulary.dueCount, 5); // all except vNotDue (and vArchived excluded)
    assert.deepEqual(belowThreshold.vocabulary.cardStates, {
      new: 2, // vNew, vExtraDue
      learning: 1, // vLearning
      review: 2, // vReviewDue, vNotDue
      relearning: 1, // vRelearning
    });
    assert.equal(belowThreshold.vocabulary.recentReviews.total, 4);
    assert.deepEqual(belowThreshold.vocabulary.recentReviews.ratings, {
      again: 1,
      hard: 0,
      good: 2,
      easy: 1,
    });
    assert.equal(belowThreshold.vocabulary.recentReviews.difficultCount, 1);
    assert.equal(belowThreshold.vocabulary.recentReviews.difficultRatio, null);

    // Now add a 5th event (rating 'hard' on vLearning at exact asOf boundary) -> total = 5, difficultCount = 2 -> ratio = 0.4 >= 0.35!
    // Wait: vLearning after 'hard' is due in 1 day (Dec 21), so dueCount becomes 4.
    h.setNow("2026-12-20T12:00:00.000Z");
    h.reviews.submitReviewForPath(englishPath.id, vLearning.id, "hard");

    // Also verify future review event is excluded when clock moves back slightly
    const atThreshold = h.service.getForLearnerPath(created.id, englishPath.id);
    assert.equal(atThreshold.vocabulary.recentReviews.total, 5);
    assert.deepEqual(atThreshold.vocabulary.recentReviews.ratings, {
      again: 1,
      hard: 1,
      good: 2,
      easy: 1,
    });
    assert.equal(atThreshold.vocabulary.recentReviews.difficultCount, 2);
    assert.equal(atThreshold.vocabulary.recentReviews.difficultRatio, 0.4);

    // Due sample prioritizes relearning/lapsed item (vRelearning) FIRST!
    assert.equal(atThreshold.dueVocabularySample.length, 4);
    assert.equal(atThreshold.dueVocabularySample[0]!.id, vRelearning.id);
    assert.equal(atThreshold.dueVocabularySample[0]!.cardState, "relearning");
    assert.equal(atThreshold.dueVocabularySample[0]!.lapses, 1);
    assert.equal(atThreshold.dueVocabularySample[0]!.recentDifficultCount, 1);

    // Recommendation rationale reflects high 30-day difficulty ratio
    const vocabRec = atThreshold.recommendations.find(
      (r) => r.kind === "vocabulary_recall",
    );
    assert.ok(vocabRec);
    assert.equal(vocabRec.id, "rec:vocabulary_recall:due");
    assert.match(vocabRec.title, /Reinforce due vocabulary/);
    assert.match(vocabRec.rationale, /2 of 5 reviews in the last 30 days/);

    // Archived vocabulary and sensitive notes/examples never appear
    const json = JSON.stringify(atThreshold);
    assert.equal(json.includes("archived_secret_term"), false);
    assert.equal(json.includes("SENSITIVE_EXAMPLE_SENTENCE"), false);
    assert.equal(json.includes("SENSITIVE_PRIVATE_NOTE"), false);

    // Tutor context marks vRelearning with needsExtraRetrieval: true
    const tutorContext = buildTutorLearningContext(atThreshold)!;
    assert.equal(tutorContext.dueVocabulary[0]!.term, "delta");
    assert.equal(tutorContext.dueVocabulary[0]!.needsExtraRetrieval, true);
    assert.equal(
      tutorContext.dueVocabulary.some((v) => v.term === "alpha"),
      true,
    );
    const alphaEntry = tutorContext.dueVocabulary.find(
      (v) => v.term === "alpha",
    )!;
    assert.equal(alphaEntry.needsExtraRetrieval, undefined);
    assert.equal(JSON.stringify(tutorContext).includes(vNew.id), false);
  } finally {
    h.db.close();
  }
});

test("LearningIntelligenceService enforces strict learner/path isolation between English and Portuguese and caps due vocabulary sample at 5", () => {
  const h = createDirectServiceHarness(new Date("2026-12-20T12:00:00.000Z"));
  try {
    const learner = h.learners.createWithInitialPaths({
      displayName: "Mateo",
      supportLanguage: "Spanish",
    });
    const englishPath = learner.learningPaths.find(
      (p) => p.targetLanguage === "English",
    )!;
    const portuguesePath = learner.learningPaths.find(
      (p) => p.targetLanguage === "Portuguese",
    )!;

    h.observations.create({
      learningPathId: englishPath.id,
      kind: "recurring_error",
      title: "English-only error",
      description: "Only belongs to English path.",
    });
    for (let i = 1; i <= 7; i += 1) {
      h.vocabulary.create({
        learningPathId: englishPath.id,
        term: `english-term-${i}`,
        meaning: `meaning-${i}`,
      });
    }

    h.observations.create({
      learningPathId: portuguesePath.id,
      kind: "demonstrated_strength",
      title: "Portuguese-only strength",
      description: "Only belongs to Portuguese path.",
    });

    const enSnapshot = h.service.getForLearnerPath(learner.id, englishPath.id);
    const ptSnapshot = h.service.getForLearnerPath(
      learner.id,
      portuguesePath.id,
    );

    assert.equal(enSnapshot.vocabulary.activeCount, 7);
    assert.equal(enSnapshot.vocabulary.dueCount, 7);
    assert.equal(
      enSnapshot.dueVocabularySample.length,
      LEARNING_INTELLIGENCE_LIMITS.maxDueVocabularySample,
    );
    assert.equal(JSON.stringify(enSnapshot).includes("Portuguese-only"), false);

    assert.equal(ptSnapshot.vocabulary.activeCount, 0);
    assert.equal(ptSnapshot.vocabulary.dueCount, 0);
    assert.equal(ptSnapshot.observations.recurringErrors.length, 0);
    assert.equal(ptSnapshot.observations.demonstratedStrengths.length, 1);
    assert.equal(JSON.stringify(ptSnapshot).includes("English-only"), false);
    assert.equal(JSON.stringify(ptSnapshot).includes("english-term-"), false);
  } finally {
    h.db.close();
  }
});

test("GET /api/learners/:learnerId/paths/:pathId/learning-intelligence validates ownership, stays read-only, does not acquire mutation lease, and hides operational data", async () => {
  const barrier = new LocalDataMutationBarrier();
  const app = buildApp({
    env: createTestEnv(),
    databasePath: ":memory:",
    logger: false,
    dataMutationBarrier: barrier,
  });

  let observedActiveMutationsDuringGet = -1;
  app.addHook("preHandler", async (request) => {
    if (
      request.routeOptions?.url ===
      "/api/learners/:learnerId/paths/:pathId/learning-intelligence"
    ) {
      observedActiveMutationsDuringGet = barrier.activeMutations;
    }
  });

  try {
    const createLearnerA = await app.inject({
      method: "POST",
      url: "/api/learners",
      payload: { displayName: "Mateo", supportLanguage: "Spanish" },
    });
    assert.equal(createLearnerA.statusCode, 201);
    const learnerA = createLearnerA.json().data as {
      id: string;
      learningPaths: LearningPath[];
    };
    const pathA = learnerA.learningPaths[0]!;

    const createLearnerB = await app.inject({
      method: "POST",
      url: "/api/learners",
      payload: { displayName: "Sofia", supportLanguage: "Spanish" },
    });
    const learnerB = createLearnerB.json().data as {
      id: string;
      learningPaths: LearningPath[];
    };
    const pathB = learnerB.learningPaths[0]!;

    // Seed a vocabulary item with notes & exampleSentence
    const vocabRes = await app.inject({
      method: "POST",
      url: `/api/learners/${learnerA.id}/paths/${pathA.id}/vocabulary`,
      payload: {
        term: "break the ice",
        meaning: "romper el hielo",
        partOfSpeech: "phrase",
        exampleSentence: "HIDDEN_EXAMPLE_TEXT",
        notes: "HIDDEN_NOTES_TEXT",
      },
    });
    assert.equal(vocabRes.statusCode, 201);

    // Invalid UUID -> 400
    const badId = await app.inject({
      method: "GET",
      url: `/api/learners/not-a-uuid/paths/${pathA.id}/learning-intelligence`,
    });
    assert.equal(badId.statusCode, 400);
    assert.equal(badId.json().error.code, "VALIDATION_ERROR");

    // Missing learner -> 404
    const missingLearner = await app.inject({
      method: "GET",
      url: `/api/learners/00000000-0000-4000-8000-000000000000/paths/${pathA.id}/learning-intelligence`,
    });
    assert.equal(missingLearner.statusCode, 404);
    assert.equal(missingLearner.json().error.code, "NOT_FOUND");

    // Missing path -> 404
    const missingPath = await app.inject({
      method: "GET",
      url: `/api/learners/${learnerA.id}/paths/00000000-0000-4000-8000-000000000000/learning-intelligence`,
    });
    assert.equal(missingPath.statusCode, 404);
    assert.equal(missingPath.json().error.code, "NOT_FOUND");

    // Cross-learner path access -> 404
    const crossLearner = await app.inject({
      method: "GET",
      url: `/api/learners/${learnerA.id}/paths/${pathB.id}/learning-intelligence`,
    });
    assert.equal(crossLearner.statusCode, 404);
    assert.equal(crossLearner.json().error.code, "NOT_FOUND");

    // Verify GET does NOT acquire a mutation lease even when a deletion lease is held!
    const deletionLease = barrier.tryAcquireDeletionLease();
    assert.equal(deletionLease.ok, true);

    const okRes = await app.inject({
      method: "GET",
      url: `/api/learners/${learnerA.id}/paths/${pathA.id}/learning-intelligence`,
    });
    if (deletionLease.ok) {
      deletionLease.lease.release();
    }

    assert.equal(okRes.statusCode, 200);
    assert.equal(observedActiveMutationsDuringGet, 0);
    assert.equal(barrier.activeMutations, 0);
    assert.equal(okRes.headers["cache-control"], "no-store");

    const snapshot = okRes.json().data as LearningIntelligenceSnapshot;
    assert.equal(snapshot.learnerId, learnerA.id);
    assert.equal(snapshot.learningPathId, pathA.id);
    assert.equal(snapshot.vocabulary.activeCount, 1);
    assert.equal(snapshot.vocabulary.dueCount, 1);
    assert.equal(snapshot.dueVocabularySample.length, 1);
    assert.equal(snapshot.dueVocabularySample[0]!.term, "break the ice");
    assert.equal(snapshot.recommendations.length, 1);
    assert.equal(snapshot.recommendations[0]!.kind, "vocabulary_recall");

    const rawBody = okRes.body;
    assert.equal(rawBody.includes("HIDDEN_EXAMPLE_TEXT"), false);
    assert.equal(rawBody.includes("HIDDEN_NOTES_TEXT"), false);
    assert.equal(rawBody.includes("transcript"), false);
  } finally {
    await app.close();
  }
});

test("LocalDataMutationBarrier fail-closed onRoute guard rejects any unclassified future mutating /api/* route while allowing read-only GET routes", async () => {
  const testApp = Fastify({ logger: false });
  registerLocalDataMutationBarrier(testApp);

  try {
    // Read-only GET route under /api/* is allowed without barrier classification
    testApp.get("/api/learners/:learnerId/paths/:pathId/learning-intelligence", async () => ({
      data: {},
    }));

    // An unclassified mutating route MUST throw immediately on registration
    assert.throws(
      () => {
        testApp.post("/api/future-unclassified-mutation", async () => ({
          ok: true,
        }));
      },
      /Unclassified mutating API route "POST \/api\/future-unclassified-mutation"/,
    );
  } finally {
    await testApp.close();
  }
});
