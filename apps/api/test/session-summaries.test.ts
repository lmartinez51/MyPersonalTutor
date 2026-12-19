import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  LearnerProfileWithPaths,
  PracticeSession,
  PracticeSessionSummary,
} from "@mypersonaltutor/shared";
import { buildApp } from "../src/app.js";
import { closeDatabase, openDatabase } from "../src/database/connection.js";
import { PracticeSessionRepository } from "../src/database/repositories/practice-session.repository.js";

async function seedLearnerAndEnglishPath(
  app: ReturnType<typeof buildApp>,
): Promise<{ learnerId: string; englishPathId: string }> {
  const learnerRes = await app.inject({
    method: "POST",
    url: "/api/learners",
    payload: {
      displayName: "Mateo",
      supportLanguage: "Spanish",
    },
  });
  assert.equal(learnerRes.statusCode, 201);
  const learner = learnerRes.json().data as LearnerProfileWithPaths;
  const englishPath = learner.learningPaths.find(
    (path) => path.targetLanguage === "English",
  )!;

  const patchPathRes = await app.inject({
    method: "PATCH",
    url: `/api/learners/${learner.id}/paths/${englishPath.id}`,
    payload: { cefrLevel: "B1" },
  });
  assert.equal(patchPathRes.statusCode, 200);

  return { learnerId: learner.id, englishPathId: englishPath.id };
}

test("GET and PUT /api/sessions/:id/summary create, read, and update reflections with server-authoritative timestamps and preserved createdAt", async () => {
  let currentTime = new Date("2026-12-18T10:00:00.000Z");
  const app = buildApp({
    databasePath: ":memory:",
    logger: false,
    nowProvider: () => currentTime,
  });

  try {
    const { learnerId, englishPathId } = await seedLearnerAndEnglishPath(app);

    // Nonexistent session returns 404 on GET and PUT
    const missingId = "11111111-1111-4111-8111-111111111111";
    const missingGet = await app.inject({
      method: "GET",
      url: `/api/sessions/${missingId}/summary`,
    });
    assert.equal(missingGet.statusCode, 404);

    const missingPut = await app.inject({
      method: "PUT",
      url: `/api/sessions/${missingId}/summary`,
      payload: { summary: "Should fail because session does not exist." },
    });
    assert.equal(missingPut.statusCode, 404);

    // Invalid UUID returns 400
    const badIdGet = await app.inject({
      method: "GET",
      url: "/api/sessions/not-a-uuid/summary",
    });
    assert.equal(badIdGet.statusCode, 400);

    // Create a completed session with legacy summaryNotes
    const createSessionRes = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId,
        learningPathId: englishPathId,
        topic: "Ordering at a cafe",
        status: "completed",
        summaryNotes: "Original legacy summary note",
      },
    });
    assert.equal(createSessionRes.statusCode, 201);
    const session = createSessionRes.json().data as PracticeSession;

    // Initial GET returns 200 with data: null
    const emptyGet = await app.inject({
      method: "GET",
      url: `/api/sessions/${session.id}/summary`,
    });
    assert.equal(emptyGet.statusCode, 200);
    assert.deepEqual(emptyGet.json(), { data: null });

    // Initial PUT creates structured reflection and ignores spoofed sessionId/timestamps
    currentTime = new Date("2026-12-18T10:25:00.000Z");
    const createSummaryRes = await app.inject({
      method: "PUT",
      url: `/api/sessions/${session.id}/summary`,
      payload: {
        sessionId: "22222222-2222-4222-8222-222222222222",
        summary: "Practiced polite coffee requests.\nUsed 'Could I have...'",
        strengths: "Natural pronunciation on common phrases.",
        corrections: "Mixed up 'much' and 'many' once.",
        nextSessionFocus: "Practice countable vs uncountable nouns.",
        createdAt: "1999-01-01T00:00:00.000Z",
        updatedAt: "1999-01-01T00:00:00.000Z",
      },
    });
    assert.equal(createSummaryRes.statusCode, 200);
    const created = createSummaryRes.json().data as PracticeSessionSummary;
    assert.deepEqual(created, {
      sessionId: session.id,
      summary: "Practiced polite coffee requests.\nUsed 'Could I have...'",
      strengths: "Natural pronunciation on common phrases.",
      corrections: "Mixed up 'much' and 'many' once.",
      nextSessionFocus: "Practice countable vs uncountable nouns.",
      createdAt: "2026-12-18T10:25:00.000Z",
      updatedAt: "2026-12-18T10:25:00.000Z",
    });

    // Subsequent GET returns persisted summary
    const fetchedRes = await app.inject({
      method: "GET",
      url: `/api/sessions/${session.id}/summary`,
    });
    assert.equal(fetchedRes.statusCode, 200);
    assert.deepEqual(fetchedRes.json().data, created);

    // Second PUT updates fields, preserves createdAt, advances updatedAt, and defaults omitted optional fields to ""
    currentTime = new Date("2026-12-18T10:40:00.000Z");
    const updateSummaryRes = await app.inject({
      method: "PUT",
      url: `/api/sessions/${session.id}/summary`,
      payload: {
        summary: "Updated reflection after reviewing notes.",
        strengths: "Spoke without switching to Spanish.",
      },
    });
    assert.equal(updateSummaryRes.statusCode, 200);
    const updated = updateSummaryRes.json().data as PracticeSessionSummary;
    assert.deepEqual(updated, {
      sessionId: session.id,
      summary: "Updated reflection after reviewing notes.",
      strengths: "Spoke without switching to Spanish.",
      corrections: "",
      nextSessionFocus: "",
      createdAt: "2026-12-18T10:25:00.000Z",
      updatedAt: "2026-12-18T10:40:00.000Z",
    });

    // Legacy PracticeSession contract and summaryNotes remain untouched
    const sessionAfterRes = await app.inject({
      method: "GET",
      url: `/api/sessions/${session.id}`,
    });
    assert.equal(sessionAfterRes.statusCode, 200);
    const sessionAfter = sessionAfterRes.json().data as PracticeSession;
    assert.equal(sessionAfter.summaryNotes, "Original legacy summary note");

    // DELETE /api/sessions/:id/summary is not exposed
    const deleteSummaryRes = await app.inject({
      method: "DELETE",
      url: `/api/sessions/${session.id}/summary`,
    });
    assert.equal(deleteSummaryRes.statusCode, 404);

    // Deleting the parent session cascades and removes the summary
    const deleteSessionRes = await app.inject({
      method: "DELETE",
      url: `/api/sessions/${session.id}`,
    });
    assert.equal(deleteSessionRes.statusCode, 204);

    const afterDeleteGet = await app.inject({
      method: "GET",
      url: `/api/sessions/${session.id}/summary`,
    });
    assert.equal(afterDeleteGet.statusCode, 404);
  } finally {
    await app.close();
  }
});

test("PUT /api/sessions/:id/summary allows cancelled sessions (disconnect and stale recovery) and rejects active or planned sessions with 409", async () => {
  let currentTime = new Date("2026-12-18T12:00:00.000Z");
  const db = openDatabase(":memory:");
  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    nowProvider: () => currentTime,
  });

  try {
    const { learnerId, englishPathId } = await seedLearnerAndEnglishPath(app);

    // 1. Planned session -> 409 Conflict
    const plannedRes = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId,
        learningPathId: englishPathId,
        topic: "Planned interview prep",
        status: "planned",
      },
    });
    const planned = plannedRes.json().data as PracticeSession;

    const plannedPut = await app.inject({
      method: "PUT",
      url: `/api/sessions/${planned.id}/summary`,
      payload: { summary: "Cannot reflect before session ends." },
    });
    assert.equal(plannedPut.statusCode, 409);

    const plannedGet = await app.inject({
      method: "GET",
      url: `/api/sessions/${planned.id}/summary`,
    });
    assert.equal(plannedGet.statusCode, 200);
    assert.deepEqual(plannedGet.json(), { data: null });

    // 2. Active session -> 409 Conflict
    const activeRes = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId,
        learningPathId: englishPathId,
        topic: "Live conversation",
        status: "active",
      },
    });
    const active = activeRes.json().data as PracticeSession;

    const activePut = await app.inject({
      method: "PUT",
      url: `/api/sessions/${active.id}/summary`,
      payload: { summary: "Cannot reflect while session is active." },
    });
    assert.equal(activePut.statusCode, 409);

    const activeGet = await app.inject({
      method: "GET",
      url: `/api/sessions/${active.id}/summary`,
    });
    assert.equal(activeGet.statusCode, 200);
    assert.deepEqual(activeGet.json(), { data: null });

    // 3. Cancelled session via unexpected_disconnect -> allowed (200)
    const cancelRes = await app.inject({
      method: "PATCH",
      url: `/api/sessions/${active.id}`,
      payload: { status: "cancelled" },
    });
    assert.equal(cancelRes.statusCode, 200);
    assert.equal(cancelRes.json().data.endReason, "unexpected_disconnect");

    currentTime = new Date("2026-12-18T12:05:00.000Z");
    const cancelledPut = await app.inject({
      method: "PUT",
      url: `/api/sessions/${active.id}/summary`,
      payload: {
        summary: "Connection dropped, but we still practiced greetings.",
        strengths: "Quick responses during warmup.",
        corrections: "",
        nextSessionFocus: "Continue travel vocabulary.",
      },
    });
    assert.equal(cancelledPut.statusCode, 200);
    assert.equal(cancelledPut.json().data.sessionId, active.id);
    assert.equal(
      cancelledPut.json().data.summary,
      "Connection dropped, but we still practiced greetings.",
    );

    // 4. Stale-recovered cancelled session -> allowed (200)
    const staleRes = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId,
        learningPathId: englishPathId,
        topic: "Interrupted phone call",
        status: "active",
      },
    });
    const staleSession = staleRes.json().data as PracticeSession;

    // Advance past 120s stale timeout and run repository recovery directly
    currentTime = new Date("2026-12-18T12:10:00.000Z");
    const sessionsRepo = new PracticeSessionRepository(db, () => currentTime);
    const recovered = sessionsRepo.recoverStaleActiveSessions();
    assert.equal(recovered.recoveredCount, 1);

    const stalePut = await app.inject({
      method: "PUT",
      url: `/api/sessions/${staleSession.id}/summary`,
      payload: {
        summary: "Reviewed phone etiquette before browser closed.",
      },
    });
    assert.equal(stalePut.statusCode, 200);
    assert.equal(stalePut.json().data.sessionId, staleSession.id);
  } finally {
    await app.close();
    closeDatabase(db);
  }
});

test("PUT /api/sessions/:id/summary validates blank summaries and maximum field lengths", async () => {
  const app = buildApp({
    databasePath: ":memory:",
    logger: false,
  });

  try {
    const { learnerId, englishPathId } = await seedLearnerAndEnglishPath(app);
    const sessionRes = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId,
        learningPathId: englishPathId,
        topic: "Weekend plans",
        status: "completed",
      },
    });
    const session = sessionRes.json().data as PracticeSession;

    const invalidPayloads = [
      {},
      { summary: "" },
      { summary: "   \n\t  " },
      { summary: "a".repeat(2001) },
      { summary: "Valid summary", strengths: "s".repeat(1501) },
      { summary: "Valid summary", corrections: "c".repeat(1501) },
      { summary: "Valid summary", nextSessionFocus: "n".repeat(1501) },
    ];

    for (const payload of invalidPayloads) {
      const response = await app.inject({
        method: "PUT",
        url: `/api/sessions/${session.id}/summary`,
        payload,
      });
      assert.equal(response.statusCode, 400);
    }

    // Confirm no row was persisted after rejected payloads
    const afterInvalid = await app.inject({
      method: "GET",
      url: `/api/sessions/${session.id}/summary`,
    });
    assert.equal(afterInvalid.statusCode, 200);
    assert.deepEqual(afterInvalid.json(), { data: null });

    // Confirm boundary lengths (2000 and 1500) succeed
    const boundaryRes = await app.inject({
      method: "PUT",
      url: `/api/sessions/${session.id}/summary`,
      payload: {
        summary: "a".repeat(2000),
        strengths: "b".repeat(1500),
        corrections: "c".repeat(1500),
        nextSessionFocus: "d".repeat(1500),
      },
    });
    assert.equal(boundaryRes.statusCode, 200);
    assert.equal(boundaryRes.json().data.summary.length, 2000);
    assert.equal(boundaryRes.json().data.strengths.length, 1500);
  } finally {
    await app.close();
  }
});
