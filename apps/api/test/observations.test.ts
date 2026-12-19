import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  LearnerProfileWithPaths,
  LearningObservation,
  LearningObservationEvidence,
  PracticeSession,
} from "@mypersonaltutor/shared";
import { buildApp } from "../src/app.js";
import { closeDatabase, openDatabase } from "../src/database/connection.js";
import { runMigrations } from "../src/database/migrations/index.js";
import { LearningObservationRepository } from "../src/database/repositories/learning-observation.repository.js";

const VALID_UUID_MISSING = "99999999-9999-4999-8999-999999999999";

async function createLearnerAndPaths(app: ReturnType<typeof buildApp>) {
  const res = await app.inject({
    method: "POST",
    url: "/api/learners",
    payload: { displayName: "Mateo", supportLanguage: "Spanish" },
  });
  assert.equal(res.statusCode, 201);
  const learner = (res.json() as { data: LearnerProfileWithPaths }).data;
  const englishPath = learner.learningPaths.find(
    (p) => p.targetLanguage === "English",
  )!;
  const portuguesePath = learner.learningPaths.find(
    (p) => p.targetLanguage === "Portuguese",
  )!;

  const enPatch = await app.inject({
    method: "PATCH",
    url: `/api/learners/${learner.id}/paths/${englishPath.id}`,
    payload: { cefrLevel: "B1" },
  });
  assert.equal(enPatch.statusCode, 200);

  const ptPatch = await app.inject({
    method: "PATCH",
    url: `/api/learners/${learner.id}/paths/${portuguesePath.id}`,
    payload: { cefrLevel: "A2" },
  });
  assert.equal(ptPatch.statusCode, 200);

  return { learner, englishPath, portuguesePath };
}

async function createSession(
  app: ReturnType<typeof buildApp>,
  params: {
    learnerId: string;
    learningPathId: string;
    topic: string;
    status: "planned" | "active" | "completed" | "cancelled";
    targetLanguage: string;
  },
): Promise<PracticeSession> {
  const res = await app.inject({
    method: "POST",
    url: "/api/sessions",
    payload: {
      learnerId: params.learnerId,
      learningPathId: params.learningPathId,
      topic: params.topic,
      status: params.status,
      targetLanguage: params.targetLanguage,
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    },
  });
  assert.equal(res.statusCode, 201);
  return (res.json() as { data: PracticeSession }).data;
}

test("manual observation creation and manual evidence mutation routes are removed; learner edit, status transitions, delete, and validation work", async () => {
  let clockMs = Date.parse("2026-12-18T10:00:00.000Z");
  const nextTick = () => {
    clockMs += 1000;
    return new Date(clockMs);
  };
  const db = openDatabase(":memory:");
  runMigrations(db);
  const obsRepo = new LearningObservationRepository(db, nextTick);
  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    nowProvider: nextTick,
  });

  try {
    const { learner, englishPath } = await createLearnerAndPaths(app);
    const baseUrl = `/api/learners/${learner.id}/paths/${englishPath.id}/observations`;

    const completedEn = await createSession(app, {
      learnerId: learner.id,
      learningPathId: englishPath.id,
      topic: "Ordering coffee",
      status: "completed",
      targetLanguage: "English",
    });

    // 1. Removed manual public endpoints return 404
    const postObsRes = await app.inject({
      method: "POST",
      url: baseUrl,
      payload: {
        kind: "recurring_error",
        title: "Manual creation disallowed",
        description: "Should not exist",
      },
    });
    assert.equal(postObsRes.statusCode, 404);

    // Seed AI-managed observations internally via repository
    const createdErr = obsRepo.create({
      learningPathId: englishPath.id,
      kind: "recurring_error",
      title: "Omitting third-person -s",
      description: "Drops -s during spontaneous speaking.\nNeeds conscious check.",
    });
    const strength = obsRepo.create({
      learningPathId: englishPath.id,
      kind: "demonstrated_strength",
      title: "Self-corrects verb tenses",
      description: "Catches past-tense slips mid-sentence.",
    });
    const strategy = obsRepo.create({
      learningPathId: englishPath.id,
      kind: "learning_strategy",
      title: "Ask for a slower example",
      description: "Works best when hearing new idioms at slower speed first.",
    });

    const postEvidenceRes = await app.inject({
      method: "POST",
      url: `${baseUrl}/${createdErr.id}/evidence`,
      payload: { sessionId: completedEn.id, note: "Manual add disallowed" },
    });
    assert.equal(postEvidenceRes.statusCode, 404);

    const deleteEvidenceRes = await app.inject({
      method: "DELETE",
      url: `${baseUrl}/${createdErr.id}/evidence/${completedEn.id}`,
    });
    assert.equal(deleteEvidenceRes.statusCode, 404);

    // 2. GET single observation
    const getRes = await app.inject({
      method: "GET",
      url: `${baseUrl}/${createdErr.id}`,
    });
    assert.equal(getRes.statusCode, 200);
    assert.deepEqual(
      (getRes.json() as { data: LearningObservation }).data,
      createdErr,
    );

    // 3. PATCH updates title/description/status and ignores client-supplied server-owned fields & kind
    const resolveRes = await app.inject({
      method: "PATCH",
      url: `${baseUrl}/${createdErr.id}`,
      payload: {
        kind: "demonstrated_strength",
        title: "  Third-person -s in present simple  ",
        description: "  Updated description.  ",
        status: "resolved",
        createdAt: "1999-01-01T00:00:00.000Z",
        updatedAt: "1999-01-01T00:00:00.000Z",
        evidenceCount: 55,
      },
    });
    assert.equal(resolveRes.statusCode, 200);
    const resolvedErr = (resolveRes.json() as { data: LearningObservation })
      .data;
    assert.equal(resolvedErr.kind, "recurring_error");
    assert.equal(resolvedErr.title, "Third-person -s in present simple");
    assert.equal(resolvedErr.description, "Updated description.");
    assert.equal(resolvedErr.status, "resolved");
    assert.equal(resolvedErr.createdAt, createdErr.createdAt);
    assert.notEqual(resolvedErr.updatedAt, createdErr.updatedAt);
    assert.notEqual(resolvedErr.updatedAt, "1999-01-01T00:00:00.000Z");
    assert.equal(resolvedErr.evidenceCount, 0);

    // 4. Archive and restore resolved observation
    const archiveRes = await app.inject({
      method: "PATCH",
      url: `${baseUrl}/${createdErr.id}`,
      payload: { status: "archived" },
    });
    assert.equal(archiveRes.statusCode, 200);
    assert.equal(archiveRes.json().data.status, "archived");

    const restoreRes = await app.inject({
      method: "PATCH",
      url: `${baseUrl}/${createdErr.id}`,
      payload: { status: "active" },
    });
    assert.equal(restoreRes.statusCode, 200);
    assert.equal(restoreRes.json().data.status, "active");

    // 5. Neither demonstrated_strength nor learning_strategy can be resolved
    for (const obs of [strength, strategy]) {
      const badResolve = await app.inject({
        method: "PATCH",
        url: `${baseUrl}/${obs.id}`,
        payload: { status: "resolved" },
      });
      assert.equal(badResolve.statusCode, 400);
      assert.equal(badResolve.json().error.code, "VALIDATION_ERROR");
    }

    // 6. Validation errors on PATCH & query
    const emptyPatch = await app.inject({
      method: "PATCH",
      url: `${baseUrl}/${createdErr.id}`,
      payload: {},
    });
    assert.equal(emptyPatch.statusCode, 400);
    assert.equal(emptyPatch.json().error.code, "VALIDATION_ERROR");

    const kindOnlyPatch = await app.inject({
      method: "PATCH",
      url: `${baseUrl}/${createdErr.id}`,
      payload: { kind: "learning_strategy" },
    });
    assert.equal(kindOnlyPatch.statusCode, 400);
    assert.equal(kindOnlyPatch.json().error.code, "VALIDATION_ERROR");

    const blankTitlePatch = await app.inject({
      method: "PATCH",
      url: `${baseUrl}/${createdErr.id}`,
      payload: { title: "  \n\t " },
    });
    assert.equal(blankTitlePatch.statusCode, 400);
    assert.equal(blankTitlePatch.json().error.code, "VALIDATION_ERROR");

    const oversizedTitlePatch = await app.inject({
      method: "PATCH",
      url: `${baseUrl}/${createdErr.id}`,
      payload: { title: "a".repeat(121) },
    });
    assert.equal(oversizedTitlePatch.statusCode, 400);
    assert.equal(oversizedTitlePatch.json().error.code, "VALIDATION_ERROR");

    const oversizedDescPatch = await app.inject({
      method: "PATCH",
      url: `${baseUrl}/${createdErr.id}`,
      payload: { description: "d".repeat(2001) },
    });
    assert.equal(oversizedDescPatch.statusCode, 400);
    assert.equal(oversizedDescPatch.json().error.code, "VALIDATION_ERROR");

    const badUuid = await app.inject({
      method: "GET",
      url: `/api/learners/not-a-uuid/paths/${englishPath.id}/observations`,
    });
    assert.equal(badUuid.statusCode, 400);
    assert.equal(badUuid.json().error.code, "VALIDATION_ERROR");

    const oversizedQuery = await app.inject({
      method: "GET",
      url: `${baseUrl}?q=${"q".repeat(201)}`,
    });
    assert.equal(oversizedQuery.statusCode, 400);
    assert.equal(oversizedQuery.json().error.code, "VALIDATION_ERROR");

    // 7. Delete observation -> 204, subsequent GET -> 404
    const deleteRes = await app.inject({
      method: "DELETE",
      url: `${baseUrl}/${strategy.id}`,
    });
    assert.equal(deleteRes.statusCode, 204);

    const afterDelete = await app.inject({
      method: "GET",
      url: `${baseUrl}/${strategy.id}`,
    });
    assert.equal(afterDelete.statusCode, 404);
    assert.equal(afterDelete.json().error.code, "NOT_FOUND");
  } finally {
    await app.close();
    closeDatabase(db);
  }
});

test("observations enforce learner/path ownership, combined status/kind/q filtering, literal search, and deterministic ordering", async () => {
  const fixedDate = new Date("2026-12-18T12:00:00.000Z");
  let useFixedClock = true;
  let tickMs = Date.parse("2026-12-18T12:05:00.000Z");
  const nowProvider = () => {
    if (useFixedClock) {
      return fixedDate;
    }
    tickMs += 1000;
    return new Date(tickMs);
  };

  const db = openDatabase(":memory:");
  runMigrations(db);
  const obsRepo = new LearningObservationRepository(db, nowProvider);
  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    nowProvider,
  });

  try {
    const {
      learner: learner1,
      englishPath: en1,
      portuguesePath: pt1,
    } = await createLearnerAndPaths(app);
    const { learner: learner2, englishPath: en2 } =
      await createLearnerAndPaths(app);

    const en1Url = `/api/learners/${learner1.id}/paths/${en1.id}/observations`;

    // Two active observations created at the exact same timestamp -> deterministic id ASC tie-break
    const obsA = obsRepo.create({
      learningPathId: en1.id,
      kind: "recurring_error",
      title: "Article omission before 100% countable nouns",
      description: "Often drops 'a/an' before job titles.",
    });
    const obsB = obsRepo.create({
      learningPathId: en1.id,
      kind: "demonstrated_strength",
      title: "Polite follow-up questions",
      description:
        "Uses snake_case style phrasing naturally in tech discussions.",
    });

    // Newer observation created with advancing clock -> appears first
    useFixedClock = false;
    const obsC = obsRepo.create({
      learningPathId: en1.id,
      kind: "recurring_error",
      title: "Preposition confusion (in/on/at)",
      description: "Needs practice with time expressions.",
    });
    await app.inject({
      method: "PATCH",
      url: `${en1Url}/${obsC.id}`,
      payload: { status: "resolved" },
    });

    const obsD = obsRepo.create({
      learningPathId: en1.id,
      kind: "learning_strategy",
      title: "Shadowing short audio clips",
      description: "Repeat 10-second segments aloud.",
    });
    await app.inject({
      method: "PATCH",
      url: `${en1Url}/${obsD.id}`,
      payload: { status: "archived" },
    });

    // Portuguese path observation stays isolated
    const obsPt = obsRepo.create({
      learningPathId: pt1.id,
      kind: "recurring_error",
      title: "Ser vs estar confusion",
      description: "Uses ser for temporary locations.",
    });

    // Default GET returns status=active only, ordered by updatedAt DESC, id ASC
    const defaultList = await app.inject({ method: "GET", url: en1Url });
    assert.equal(defaultList.statusCode, 200);
    const defaultItems = (defaultList.json() as { data: LearningObservation[] })
      .data;
    const expectedActiveIds = [obsA.id, obsB.id].sort();
    assert.deepEqual(
      defaultItems.map((i) => i.id),
      expectedActiveIds,
    );

    // Filter status=resolved & kind=recurring_error
    const resolvedList = await app.inject({
      method: "GET",
      url: `${en1Url}?status=resolved&kind=recurring_error`,
    });
    assert.equal(resolvedList.statusCode, 200);
    assert.deepEqual(
      (resolvedList.json() as { data: LearningObservation[] }).data.map(
        (i) => i.id,
      ),
      [obsC.id],
    );

    // Filter status=all returns all 4 English observations, newest updatedAt first
    const allList = await app.inject({
      method: "GET",
      url: `${en1Url}?status=all`,
    });
    assert.equal(allList.statusCode, 200);
    assert.deepEqual(
      (allList.json() as { data: LearningObservation[] }).data.map((i) => i.id),
      [obsD.id, obsC.id, ...expectedActiveIds],
    );

    // Literal search q matches '%' and '_' literally
    const percentSearch = await app.inject({
      method: "GET",
      url: `${en1Url}?status=all&q=${encodeURIComponent("100%")}`,
    });
    assert.deepEqual(
      (percentSearch.json() as { data: LearningObservation[] }).data.map(
        (i) => i.id,
      ),
      [obsA.id],
    );

    const underscoreSearch = await app.inject({
      method: "GET",
      url: `${en1Url}?status=all&q=${encodeURIComponent("snake_case")}`,
    });
    assert.deepEqual(
      (underscoreSearch.json() as { data: LearningObservation[] }).data.map(
        (i) => i.id,
      ),
      [obsB.id],
    );

    // Cross-learner and cross-path ownership isolation -> 404
    const wrongLearnerPath = await app.inject({
      method: "GET",
      url: `/api/learners/${learner2.id}/paths/${en1.id}/observations`,
    });
    assert.equal(wrongLearnerPath.statusCode, 404);

    const wrongPathObs = await app.inject({
      method: "GET",
      url: `${en1Url}/${obsPt.id}`,
    });
    assert.equal(wrongPathObs.statusCode, 404);

    const otherLearnerList = await app.inject({
      method: "GET",
      url: `/api/learners/${learner2.id}/paths/${en2.id}/observations?status=all`,
    });
    assert.equal(otherLearnerList.statusCode, 200);
    assert.deepEqual(otherLearnerList.json().data, []);
  } finally {
    await app.close();
    closeDatabase(db);
  }
});

test("read-only evidence GET returns linked session metadata, updates derived evidenceCount, and preserves cascade semantics", async () => {
  let clockMs = Date.parse("2026-12-18T14:00:00.000Z");
  const nowProvider = () => {
    clockMs += 1000;
    return new Date(clockMs);
  };
  const db = openDatabase(":memory:");
  runMigrations(db);
  const obsRepo = new LearningObservationRepository(db, nowProvider);
  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    nowProvider,
  });

  try {
    const { learner, englishPath } = await createLearnerAndPaths(app);
    const enUrl = `/api/learners/${learner.id}/paths/${englishPath.id}/observations`;

    const completedEn1 = await createSession(app, {
      learnerId: learner.id,
      learningPathId: englishPath.id,
      topic: "Ordering coffee",
      status: "completed",
      targetLanguage: "English",
    });
    const cancelledEn2 = await createSession(app, {
      learnerId: learner.id,
      learningPathId: englishPath.id,
      topic: "Airport check-in",
      status: "cancelled",
      targetLanguage: "English",
    });

    const obs = obsRepo.create({
      learningPathId: englishPath.id,
      kind: "recurring_error",
      title: "Countable vs uncountable nouns",
      description: "Uses 'much' with plural countable nouns.",
    });

    obsRepo.addEvidenceForObservation(englishPath.id, obs.id, {
      sessionId: completedEn1.id,
      note: "Said 'much cups' instead of 'many cups'.",
    });
    obsRepo.addEvidenceForObservation(englishPath.id, obs.id, {
      sessionId: cancelledEn2.id,
      note: "",
    });

    const evUrl = `${enUrl}/${obs.id}/evidence`;

    // GET /evidence returns ordered list (observedAt DESC, sessionId ASC) + metadata
    const listEv = await app.inject({ method: "GET", url: evUrl });
    assert.equal(listEv.statusCode, 200);
    const evList = (listEv.json() as { data: LearningObservationEvidence[] })
      .data;
    assert.deepEqual(
      evList.map((e) => e.sessionId),
      [cancelledEn2.id, completedEn1.id],
    );
    assert.equal(evList[0]!.session.topic, "Airport check-in");
    assert.equal(evList[1]!.session.topic, "Ordering coffee");
    assert.equal(evList[1]!.note, "Said 'much cups' instead of 'many cups'.");

    // Derived evidenceCount is 2
    const getObs2 = await app.inject({
      method: "GET",
      url: `${enUrl}/${obs.id}`,
    });
    assert.equal(getObs2.json().data.evidenceCount, 2);

    // Deleting a parent practice session cascades its evidence and decrements evidenceCount -> 1
    const deleteSessionRes = await app.inject({
      method: "DELETE",
      url: `/api/sessions/${cancelledEn2.id}`,
    });
    assert.equal(deleteSessionRes.statusCode, 204);

    const getObs1 = await app.inject({
      method: "GET",
      url: `${enUrl}/${obs.id}`,
    });
    assert.equal(getObs1.statusCode, 200);
    assert.equal(getObs1.json().data.evidenceCount, 1);

    // Deleting observation removes its evidence while surviving practice session stays intact
    const delObs = await app.inject({
      method: "DELETE",
      url: `${enUrl}/${obs.id}`,
    });
    assert.equal(delObs.statusCode, 204);

    const sessionStillExists = await app.inject({
      method: "GET",
      url: `/api/sessions/${completedEn1.id}`,
    });
    assert.equal(sessionStillExists.statusCode, 200);

    const evAfterObsDelete = await app.inject({ method: "GET", url: evUrl });
    assert.equal(evAfterObsDelete.statusCode, 404);

    // Missing observation returns 404
    const missingEv = await app.inject({
      method: "GET",
      url: `${enUrl}/${VALID_UUID_MISSING}/evidence`,
    });
    assert.equal(missingEv.statusCode, 404);
  } finally {
    await app.close();
    closeDatabase(db);
  }
});
