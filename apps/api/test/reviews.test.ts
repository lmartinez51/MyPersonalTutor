import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  LearnerProfileWithPaths,
  SubmitVocabularyReviewResponse,
  VocabularyItem,
  VocabularyReviewEvent,
  VocabularyReviewQueueResponse,
} from "@mypersonaltutor/shared";
import { buildApp } from "../src/app.js";
import { closeDatabase, openDatabase } from "../src/database/connection.js";
import { runMigrations } from "../src/database/migrations/index.js";
import { VocabularyReviewRepository } from "../src/database/repositories/vocabulary-review.repository.js";
import { VocabularyRepository } from "../src/database/repositories/vocabulary.repository.js";

async function createLearnerAndPaths(
  app: ReturnType<typeof buildApp>,
  displayName = "Mateo",
): Promise<{
  learner: LearnerProfileWithPaths;
  englishPathId: string;
  portuguesePathId: string;
}> {
  const res = await app.inject({
    method: "POST",
    url: "/api/learners",
    payload: { displayName, supportLanguage: "Spanish" },
  });
  assert.equal(res.statusCode, 201);
  const learner = res.json().data as LearnerProfileWithPaths;
  const english = learner.learningPaths.find(
    (path) => path.targetLanguage === "English",
  )!;
  const portuguese = learner.learningPaths.find(
    (path) => path.targetLanguage === "Portuguese",
  )!;
  return {
    learner,
    englishPathId: english.id,
    portuguesePathId: portuguese.id,
  };
}

test("new vocabulary gets initial review state, due queue filters/orders/limits accurately, and ratings record transitions and history", async () => {
  let currentNow = new Date("2026-12-18T10:00:00.000Z");
  const app = buildApp({
    databasePath: ":memory:",
    logger: false,
    nowProvider: () => new Date(currentNow.getTime()),
  });

  try {
    const { learner, englishPathId, portuguesePathId } =
      await createLearnerAndPaths(app);
    const enVocabUrl = `/api/learners/${learner.id}/paths/${englishPathId}/vocabulary`;
    const ptVocabUrl = `/api/learners/${learner.id}/paths/${portuguesePathId}/vocabulary`;
    const enQueueUrl = `/api/learners/${learner.id}/paths/${englishPathId}/review-queue`;
    const ptQueueUrl = `/api/learners/${learner.id}/paths/${portuguesePathId}/review-queue`;

    // Create 3 English items (2 at same timestamp to verify normalized_term tie-break, 1 later)
    const createBeta = await app.inject({
      method: "POST",
      url: enVocabUrl,
      payload: { term: "beta phrase", meaning: "frase beta" },
    });
    assert.equal(createBeta.statusCode, 201);
    const beta = createBeta.json().data as VocabularyItem;

    const createAlpha = await app.inject({
      method: "POST",
      url: enVocabUrl,
      payload: { term: "Alpha phrase", meaning: "frase alfa" },
    });
    assert.equal(createAlpha.statusCode, 201);
    const alpha = createAlpha.json().data as VocabularyItem;

    currentNow = new Date("2026-12-18T10:05:00.000Z");
    const createGamma = await app.inject({
      method: "POST",
      url: enVocabUrl,
      payload: { term: "gamma phrase", meaning: "frase gamma" },
    });
    assert.equal(createGamma.statusCode, 201);
    const gamma = createGamma.json().data as VocabularyItem;

    // Create 1 Portuguese item to confirm strict path isolation
    const createPt = await app.inject({
      method: "POST",
      url: ptVocabUrl,
      payload: { term: "tudo bem", meaning: "todo bien" },
    });
    assert.equal(createPt.statusCode, 201);

    // Due queue with limit=2 still reports dueCount=3 and deterministic order: alpha, beta, (gamma omitted by limit)
    const queueRes = await app.inject({
      method: "GET",
      url: `${enQueueUrl}?limit=2`,
    });
    assert.equal(queueRes.statusCode, 200);
    const queue = queueRes.json().data as VocabularyReviewQueueResponse;
    assert.equal(queue.dueCount, 3);
    assert.equal(queue.asOf, "2026-12-18T10:05:00.000Z");
    assert.deepEqual(
      queue.items.map((entry) => entry.item.id),
      [alpha.id, beta.id],
    );
    assert.equal(queue.items[0]!.reviewState.cardState, "new");
    assert.equal(queue.items[0]!.reviewState.easeFactor, 2.5);
    assert.equal(queue.items[0]!.reviewState.intervalDays, 0);
    assert.equal(queue.items[0]!.reviewState.dueAt, alpha.createdAt);

    // Portuguese queue only contains Portuguese item
    const ptQueue = (
      await app.inject({ method: "GET", url: ptQueueUrl })
    ).json().data as VocabularyReviewQueueResponse;
    assert.equal(ptQueue.dueCount, 1);
    assert.equal(ptQueue.items[0]!.item.term, "tudo bem");

    // Submit Good on alpha while attempting to spoof client timestamp/interval/ease -> server ignores spoofed fields
    currentNow = new Date("2026-12-18T12:00:00.000Z");
    const review1Res = await app.inject({
      method: "POST",
      url: `${enVocabUrl}/${alpha.id}/reviews`,
      payload: {
        rating: "good",
        reviewedAt: "2000-01-01T00:00:00.000Z",
        dueAt: "2000-01-02T00:00:00.000Z",
        intervalDays: 99,
        easeFactor: 2.8,
        repetitions: 10,
        lapses: 5,
      },
    });
    assert.equal(review1Res.statusCode, 201);
    const review1 = review1Res.json().data as SubmitVocabularyReviewResponse;
    assert.equal(review1.reviewState.cardState, "review");
    assert.equal(review1.reviewState.intervalDays, 1);
    assert.equal(review1.reviewState.repetitions, 1);
    assert.equal(review1.reviewState.easeFactor, 2.5);
    assert.equal(review1.reviewState.dueAt, "2026-12-19T12:00:00.000Z");
    assert.equal(review1.reviewState.lastReviewedAt, "2026-12-18T12:00:00.000Z");

    assert.equal(review1.event.rating, "good");
    assert.equal(review1.event.reviewedAt, "2026-12-18T12:00:00.000Z");
    assert.equal(review1.event.cardStateBefore, "new");
    assert.equal(review1.event.cardStateAfter, "review");
    assert.equal(review1.event.intervalDaysBefore, 0);
    assert.equal(review1.event.intervalDaysAfter, 1);
    assert.equal(review1.event.repetitionsBefore, 0);
    assert.equal(review1.event.repetitionsAfter, 1);
    assert.equal(review1.event.dueAtBefore, alpha.createdAt);
    assert.equal(review1.event.dueAtAfter, "2026-12-19T12:00:00.000Z");

    // Alpha is now future-due, so English dueCount drops to 2 (beta, gamma)
    const queueAfter1 = (
      await app.inject({ method: "GET", url: enQueueUrl })
    ).json().data as VocabularyReviewQueueResponse;
    assert.equal(queueAfter1.dueCount, 2);
    assert.deepEqual(
      queueAfter1.items.map((entry) => entry.item.id),
      [beta.id, gamma.id],
    );

    // Advance 1 day -> alpha is due again; submit Good -> 6 days
    currentNow = new Date("2026-12-19T12:00:00.000Z");
    const review2Res = await app.inject({
      method: "POST",
      url: `${enVocabUrl}/${alpha.id}/reviews`,
      payload: { rating: "good" },
    });
    assert.equal(review2Res.statusCode, 201);
    const review2 = review2Res.json().data as SubmitVocabularyReviewResponse;
    assert.equal(review2.reviewState.intervalDays, 6);
    assert.equal(review2.reviewState.repetitions, 2);
    assert.equal(review2.reviewState.dueAt, "2026-12-25T12:00:00.000Z");

    // Advance 6 days -> submit Easy -> ceil(ceil(6 * 2.5) * 1.3) = ceil(15 * 1.3) = 20 days, ease = 2.65
    currentNow = new Date("2026-12-25T12:00:00.000Z");
    const review3Res = await app.inject({
      method: "POST",
      url: `${enVocabUrl}/${alpha.id}/reviews`,
      payload: { rating: "easy" },
    });
    assert.equal(review3Res.statusCode, 201);
    const review3 = review3Res.json().data as SubmitVocabularyReviewResponse;
    assert.equal(review3.reviewState.intervalDays, 20);
    assert.equal(review3.reviewState.repetitions, 3);
    assert.equal(review3.reviewState.easeFactor, 2.65);

    // Review history is newest-first and respects limit
    const historyRes = await app.inject({
      method: "GET",
      url: `${enVocabUrl}/${alpha.id}/reviews?limit=2`,
    });
    assert.equal(historyRes.statusCode, 200);
    const history = historyRes.json().data as VocabularyReviewEvent[];
    assert.equal(history.length, 2);
    assert.equal(history[0]!.id, review3.event.id);
    assert.equal(history[1]!.id, review2.event.id);
  } finally {
    await app.close();
  }
});

test("archive/restore preserves review schedule, editing preserves schedule, ownership/validation errors work, and delete cascades", async () => {
  let currentNow = new Date("2026-12-18T10:00:00.000Z");
  const app = buildApp({
    databasePath: ":memory:",
    logger: false,
    nowProvider: () => new Date(currentNow.getTime()),
  });

  try {
    const first = await createLearnerAndPaths(app, "Mateo");
    const second = await createLearnerAndPaths(app, "Lucia");

    const enVocabUrl = `/api/learners/${first.learner.id}/paths/${first.englishPathId}/vocabulary`;
    const ptVocabUrl = `/api/learners/${first.learner.id}/paths/${first.portuguesePathId}/vocabulary`;
    const enQueueUrl = `/api/learners/${first.learner.id}/paths/${first.englishPathId}/review-queue`;

    const createdRes = await app.inject({
      method: "POST",
      url: enVocabUrl,
      payload: { term: "break a leg", meaning: "buena suerte" },
    });
    assert.equal(createdRes.statusCode, 201);
    const item = createdRes.json().data as VocabularyItem;

    // Rate Good -> due in 1 day (Dec 19 10:00)
    const rated = (
      await app.inject({
        method: "POST",
        url: `${enVocabUrl}/${item.id}/reviews`,
        payload: { rating: "good" },
      })
    ).json().data as SubmitVocabularyReviewResponse;
    assert.equal(rated.reviewState.dueAt, "2026-12-19T10:00:00.000Z");

    // Editing vocabulary text/meaning must NOT reset review schedule
    await app.inject({
      method: "PATCH",
      url: `${enVocabUrl}/${item.id}`,
      payload: { meaning: "mucha suerte (teatro)" },
    });

    // Archive item -> excluded from due queue even after becoming overdue
    await app.inject({
      method: "PATCH",
      url: `${enVocabUrl}/${item.id}`,
      payload: { status: "archived" },
    });

    currentNow = new Date("2026-12-20T10:00:00.000Z");
    const queueWhileArchived = (
      await app.inject({ method: "GET", url: enQueueUrl })
    ).json().data as VocabularyReviewQueueResponse;
    assert.equal(queueWhileArchived.dueCount, 0);

    // Submitting a review for an archived item returns 409 Conflict
    const archivedReviewRes = await app.inject({
      method: "POST",
      url: `${enVocabUrl}/${item.id}/reviews`,
      payload: { rating: "good" },
    });
    assert.equal(archivedReviewRes.statusCode, 409);
    assert.match(archivedReviewRes.json().error.message, /archived/i);

    // Restoring the item preserves its schedule and makes it immediately due since Dec 19 <= Dec 20
    await app.inject({
      method: "PATCH",
      url: `${enVocabUrl}/${item.id}`,
      payload: { status: "active" },
    });

    const queueAfterRestore = (
      await app.inject({ method: "GET", url: enQueueUrl })
    ).json().data as VocabularyReviewQueueResponse;
    assert.equal(queueAfterRestore.dueCount, 1);
    assert.equal(queueAfterRestore.items[0]!.reviewState.cardState, "review");
    assert.equal(queueAfterRestore.items[0]!.reviewState.repetitions, 1);
    assert.equal(
      queueAfterRestore.items[0]!.reviewState.dueAt,
      "2026-12-19T10:00:00.000Z",
    );

    // History is still intact after archive + restore
    const historyAfterRestore = (
      await app.inject({ method: "GET", url: `${enVocabUrl}/${item.id}/reviews` })
    ).json().data as VocabularyReviewEvent[];
    assert.equal(historyAfterRestore.length, 1);

    // Validation & ownership errors
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: `${enVocabUrl}/${item.id}/reviews`,
          payload: { rating: "perfect" },
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (
        await app.inject({
          method: "GET",
          url: `${enQueueUrl}?limit=0`,
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (
        await app.inject({
          method: "GET",
          url: `${enQueueUrl}?limit=51`,
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: `${ptVocabUrl}/${item.id}/reviews`,
          payload: { rating: "good" },
        })
      ).statusCode,
      404,
    );
    assert.equal(
      (
        await app.inject({
          method: "GET",
          url: `/api/learners/${second.learner.id}/paths/${first.englishPathId}/review-queue`,
        })
      ).statusCode,
      404,
    );
    assert.equal(
      (
        await app.inject({
          method: "GET",
          url: `${ptVocabUrl}/${item.id}/reviews`,
        })
      ).statusCode,
      404,
    );

    // Permanent delete cascades to review state and events
    const delRes = await app.inject({
      method: "DELETE",
      url: `${enVocabUrl}/${item.id}`,
    });
    assert.equal(delRes.statusCode, 204);
    const queueAfterDelete = (
      await app.inject({ method: "GET", url: enQueueUrl })
    ).json().data as VocabularyReviewQueueResponse;
    assert.equal(queueAfterDelete.dueCount, 0);
  } finally {
    await app.close();
  }
});

test("repository transactions roll back atomically on create-state failure, review-update failure, and reject missing review state invariant", () => {
  const db = openDatabase(":memory:");
  try {
    runMigrations(db);
    const fixedNow = () => new Date("2026-12-18T12:00:00.000Z");
    const vocabRepo = new VocabularyRepository(db, fixedNow);
    const reviewRepo = new VocabularyReviewRepository(db, fixedNow);

    // Seed learner + path
    const nowIso = fixedNow().toISOString();
    db.prepare(
      `INSERT INTO learner_profiles (id, display_name, support_language, created_at, updated_at)
       VALUES ('learner-1', 'Mateo', 'Spanish', ?, ?)`,
    ).run(nowIso, nowIso);
    db.prepare(
      `INSERT INTO learning_paths (id, learner_id, target_language, cefr_level, correction_mode, created_at, updated_at)
       VALUES ('path-en', 'learner-1', 'English', 'B1', 'important-mistakes-only', ?, ?)`,
    ).run(nowIso, nowIso);

    // 1. Force vocabulary_review_states INSERT failure -> vocabulary_items insert MUST roll back
    db.exec(`
      CREATE TRIGGER trg_test_fail_state_insert
      BEFORE INSERT ON vocabulary_review_states
      BEGIN
        SELECT RAISE(ABORT, 'simulated initial state insert failure');
      END;
    `);
    assert.throws(
      () =>
        vocabRepo.create({
          learningPathId: "path-en",
          term: "rollback me",
          meaning: "reviérteme",
        }),
      /simulated initial state insert failure/,
    );
    assert.equal(vocabRepo.listByPath("path-en").length, 0);
    db.exec("DROP TRIGGER trg_test_fail_state_insert;");

    // Create item cleanly now
    const created = vocabRepo.create({
      learningPathId: "path-en",
      term: "atomic check",
      meaning: "verificación atómica",
    });
    assert.equal(
      reviewRepo.findStateForPath("path-en", created.id)?.cardState,
      "new",
    );

    // 2. Force vocabulary_review_states UPDATE failure -> review event INSERT MUST roll back
    db.exec(`
      CREATE TRIGGER trg_test_fail_state_update
      BEFORE UPDATE ON vocabulary_review_states
      BEGIN
        SELECT RAISE(ABORT, 'simulated state update failure');
      END;
    `);
    assert.throws(
      () => reviewRepo.submitReviewForPath("path-en", created.id, "good"),
      /simulated state update failure/,
    );
    assert.deepEqual(reviewRepo.listHistoryForPath("path-en", created.id), []);
    assert.equal(
      reviewRepo.findStateForPath("path-en", created.id)?.cardState,
      "new",
    );
    db.exec("DROP TRIGGER trg_test_fail_state_update;");

    // 3. Missing review state row for an active item fails loudly as an internal invariant error (no silent fabrication)
    db.prepare(
      "DELETE FROM vocabulary_review_states WHERE vocabulary_item_id = ?",
    ).run(created.id);
    assert.throws(
      () => reviewRepo.submitReviewForPath("path-en", created.id, "good"),
      /invariant violated/i,
    );
    assert.deepEqual(reviewRepo.listHistoryForPath("path-en", created.id), []);
  } finally {
    closeDatabase(db);
  }
});

test("review endpoint enforces due-only reviews, rejects premature and future-due submissions with 409, and accepts once clock reaches dueAt", async () => {
  let currentNow = new Date("2026-12-18T10:00:00.000Z");
  const app = buildApp({
    databasePath: ":memory:",
    logger: false,
    nowProvider: () => new Date(currentNow.getTime()),
  });

  try {
    const { learner, englishPathId } = await createLearnerAndPaths(app);
    const enVocabUrl = `/api/learners/${learner.id}/paths/${englishPathId}/vocabulary`;
    const enQueueUrl = `/api/learners/${learner.id}/paths/${englishPathId}/review-queue`;

    // Create item A at 10:00:00Z -> initially due immediately at 10:00:00Z
    const createRes = await app.inject({
      method: "POST",
      url: enVocabUrl,
      payload: { term: "on the same page", meaning: "estar de acuerdo" },
    });
    assert.equal(createRes.statusCode, 201);
    const item = createRes.json().data as VocabularyItem;

    // Submit first valid rating while due -> advances dueAt to 2026-12-19T10:00:00.000Z
    const firstReviewRes = await app.inject({
      method: "POST",
      url: `${enVocabUrl}/${item.id}/reviews`,
      payload: { rating: "good" },
    });
    assert.equal(firstReviewRes.statusCode, 201);
    const firstReview = firstReviewRes.json()
      .data as SubmitVocabularyReviewResponse;
    assert.equal(firstReview.reviewState.cardState, "review");
    assert.equal(firstReview.reviewState.intervalDays, 1);
    assert.equal(firstReview.reviewState.repetitions, 1);
    assert.equal(firstReview.reviewState.easeFactor, 2.5);
    assert.equal(firstReview.reviewState.dueAt, "2026-12-19T10:00:00.000Z");

    // Immediately submit a second rating without advancing the clock -> 409 Conflict
    const immediateSecondRes = await app.inject({
      method: "POST",
      url: `${enVocabUrl}/${item.id}/reviews`,
      payload: { rating: "easy" },
    });
    assert.equal(immediateSecondRes.statusCode, 409);
    assert.equal(immediateSecondRes.json().error.code, "CONFLICT");
    assert.match(
      immediateSecondRes.json().error.message,
      /2026-12-19T10:00:00\.000Z/,
    );

    // Verify review event count remains unchanged (still 1)
    const historyAfterRejected = (
      await app.inject({
        method: "GET",
        url: `${enVocabUrl}/${item.id}/reviews`,
      })
    ).json().data as VocabularyReviewEvent[];
    assert.equal(historyAfterRejected.length, 1);
    assert.equal(historyAfterRejected[0]!.id, firstReview.event.id);

    // Verify review state remains exactly as after the first accepted review
    // (1ms before dueAt is still not due and returns 409 without adding events)
    currentNow = new Date("2026-12-19T09:59:59.999Z");
    const justBeforeDueRes = await app.inject({
      method: "POST",
      url: `${enVocabUrl}/${item.id}/reviews`,
      payload: { rating: "good" },
    });
    assert.equal(justBeforeDueRes.statusCode, 409);
    assert.match(
      justBeforeDueRes.json().error.message,
      /2026-12-19T10:00:00\.000Z/,
    );

    const historyBeforeDue = (
      await app.inject({
        method: "GET",
        url: `${enVocabUrl}/${item.id}/reviews`,
      })
    ).json().data as VocabularyReviewEvent[];
    assert.equal(historyBeforeDue.length, 1);

    // Advance clock to exact stored dueAt -> review is accepted and before-snapshot matches first review state
    currentNow = new Date("2026-12-19T10:00:00.000Z");
    const queueAtDue = (
      await app.inject({ method: "GET", url: enQueueUrl })
    ).json().data as VocabularyReviewQueueResponse;
    assert.equal(queueAtDue.dueCount, 1);
    assert.deepEqual(queueAtDue.items[0]!.reviewState, firstReview.reviewState);

    const acceptedAtDueRes = await app.inject({
      method: "POST",
      url: `${enVocabUrl}/${item.id}/reviews`,
      payload: { rating: "good" },
    });
    assert.equal(acceptedAtDueRes.statusCode, 201);
    const acceptedAtDue = acceptedAtDueRes.json()
      .data as SubmitVocabularyReviewResponse;
    assert.equal(acceptedAtDue.event.dueAtBefore, firstReview.reviewState.dueAt);
    assert.equal(
      acceptedAtDue.event.cardStateBefore,
      firstReview.reviewState.cardState,
    );
    assert.equal(
      acceptedAtDue.event.intervalDaysBefore,
      firstReview.reviewState.intervalDays,
    );
    assert.equal(
      acceptedAtDue.event.easeFactorBefore,
      firstReview.reviewState.easeFactor,
    );
    assert.equal(
      acceptedAtDue.event.repetitionsBefore,
      firstReview.reviewState.repetitions,
    );
    assert.equal(
      acceptedAtDue.event.lapsesBefore,
      firstReview.reviewState.lapses,
    );
    assert.equal(acceptedAtDue.reviewState.intervalDays, 6);
    assert.equal(acceptedAtDue.reviewState.repetitions, 2);

    const historyAfterSecond = (
      await app.inject({
        method: "GET",
        url: `${enVocabUrl}/${item.id}/reviews`,
      })
    ).json().data as VocabularyReviewEvent[];
    assert.equal(historyAfterSecond.length, 2);

    // Future-due unreviewed item returns 409 without creating any review event
    currentNow = new Date("2026-12-20T15:00:00.000Z");
    const futureCreateRes = await app.inject({
      method: "POST",
      url: enVocabUrl,
      payload: { term: "ahead of schedule", meaning: "adelantado" },
    });
    assert.equal(futureCreateRes.statusCode, 201);
    const futureItem = futureCreateRes.json().data as VocabularyItem;

    // Move injected clock earlier than the item's stored dueAt (2026-12-20T15:00:00.000Z)
    currentNow = new Date("2026-12-20T14:00:00.000Z");
    const futureReviewRes = await app.inject({
      method: "POST",
      url: `${enVocabUrl}/${futureItem.id}/reviews`,
      payload: { rating: "good" },
    });
    assert.equal(futureReviewRes.statusCode, 409);
    assert.equal(futureReviewRes.json().error.code, "CONFLICT");
    assert.match(
      futureReviewRes.json().error.message,
      /2026-12-20T15:00:00\.000Z/,
    );

    const futureHistory = (
      await app.inject({
        method: "GET",
        url: `${enVocabUrl}/${futureItem.id}/reviews`,
      })
    ).json().data as VocabularyReviewEvent[];
    assert.deepEqual(futureHistory, []);
  } finally {
    await app.close();
  }
});

test("repository submitReviewForPath preserves exact stored state when rejecting premature reviews", () => {
  const db = openDatabase(":memory:");
  try {
    runMigrations(db);
    let currentNow = new Date("2026-12-18T12:00:00.000Z");
    const clock = () => new Date(currentNow.getTime());
    const vocabRepo = new VocabularyRepository(db, clock);
    const reviewRepo = new VocabularyReviewRepository(db, clock);

    const nowIso = currentNow.toISOString();
    db.prepare(
      `INSERT INTO learner_profiles (id, display_name, support_language, created_at, updated_at)
       VALUES ('learner-due', 'Mateo', 'Spanish', ?, ?)`,
    ).run(nowIso, nowIso);
    db.prepare(
      `INSERT INTO learning_paths (id, learner_id, target_language, cefr_level, correction_mode, created_at, updated_at)
       VALUES ('path-en', 'learner-due', 'English', 'B1', 'important-mistakes-only', ?, ?)`,
    ).run(nowIso, nowIso);

    const created = vocabRepo.create({
      learningPathId: "path-en",
      term: "under the weather",
      meaning: "sentirse mal",
    });

    const accepted = reviewRepo.submitReviewForPath("path-en", created.id, "again");
    assert.equal(accepted.reviewState.dueAt, "2026-12-18T12:10:00.000Z");

    // 5 minutes later -> still before dueAt (12:10:00Z), rejected atomically
    currentNow = new Date("2026-12-18T12:05:00.000Z");
    assert.throws(
      () => reviewRepo.submitReviewForPath("path-en", created.id, "good"),
      /not due for review yet.*2026-12-18T12:10:00\.000Z/i,
    );

    assert.deepEqual(
      reviewRepo.findStateForPath("path-en", created.id),
      accepted.reviewState,
    );
    assert.equal(reviewRepo.listHistoryForPath("path-en", created.id)?.length, 1);

    // At 12:10:00Z -> accepted cleanly
    currentNow = new Date("2026-12-18T12:10:00.000Z");
    const secondAccepted = reviewRepo.submitReviewForPath(
      "path-en",
      created.id,
      "good",
    );
    assert.equal(secondAccepted.reviewState.cardState, "review");
    assert.equal(secondAccepted.reviewState.intervalDays, 1);
    assert.equal(reviewRepo.listHistoryForPath("path-en", created.id)?.length, 2);
  } finally {
    closeDatabase(db);
  }
});
