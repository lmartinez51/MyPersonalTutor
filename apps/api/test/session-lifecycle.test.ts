import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import type {
  LearnerProfileWithPaths,
  PracticeSession,
  PracticeSessionHeartbeatResponse,
} from "@mypersonaltutor/shared";
import { buildApp } from "../src/app.js";
import { closeDatabase, openDatabase } from "../src/database/connection.js";
import { runMigrations } from "../src/database/migrations/index.js";
import { LearnerProfileRepository } from "../src/database/repositories/learner-profile.repository.js";
import { LearningPathRepository } from "../src/database/repositories/learning-path.repository.js";
import { PracticeSessionRepository } from "../src/database/repositories/practice-session.repository.js";
import {
  SESSION_HEARTBEAT_INTERVAL_MS,
  SESSION_RECOVERY_SWEEP_INTERVAL_MS,
  SESSION_STALE_TIMEOUT_MS,
} from "../src/modules/sessions/lifecycle.js";
import {
  registerSessionRecoveryWorker,
  type IntervalTimerHandle,
} from "../src/modules/sessions/recovery-worker.js";
import { ConflictError, NotFoundError } from "../src/plugins/error-handler.js";

function seedLearnerWithConfiguredPath(db: ReturnType<typeof openDatabase>): {
  learnerId: string;
  englishPathId: string;
} {
  const learners = new LearnerProfileRepository(db);
  const paths = new LearningPathRepository(db);
  const created = learners.createWithInitialPaths({
    displayName: "Mateo",
    supportLanguage: "Spanish",
  });
  const english = created.learningPaths.find(
    (path) => path.targetLanguage === "English",
  )!;
  paths.updateForLearner(created.id, english.id, { cefrLevel: "B1" });
  return { learnerId: created.id, englishPathId: english.id };
}

test("server-owned session lifecycle timing constants match the 30s/120s/30s contract", () => {
  assert.equal(SESSION_HEARTBEAT_INTERVAL_MS, 30_000);
  assert.equal(SESSION_STALE_TIMEOUT_MS, 120_000);
  assert.equal(SESSION_RECOVERY_SWEEP_INTERVAL_MS, 30_000);
});

test("PracticeSessionRepository heartbeat, normal termination endReason, and deterministic stale-session recovery", () => {
  const db = openDatabase(":memory:");
  try {
    runMigrations(db);
    const { learnerId, englishPathId } = seedLearnerWithConfiguredPath(db);

    let currentNow = new Date("2026-12-18T10:00:00.000Z");
    const sessions = new PracticeSessionRepository(
      db,
      () => new Date(currentNow.getTime()),
    );

    const readLastActivity = (id: string): string =>
      (
        db
          .prepare("SELECT last_activity_at FROM practice_sessions WHERE id = ?")
          .get(id) as { last_activity_at: string }
      ).last_activity_at;

    // 1. Create active, planned, completed, and cancelled sessions at 10:00:00Z
    const activeFresh = sessions.create({
      learnerId,
      learningPathId: englishPathId,
      topic: "Fresh active session",
      status: "active",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });
    assert.equal(activeFresh.endReason, null);
    assert.equal(readLastActivity(activeFresh.id), "2026-12-18T10:00:00.000Z");

    const activeExactCutoff = sessions.create({
      learnerId,
      learningPathId: englishPathId,
      topic: "Exact cutoff session",
      status: "active",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });

    const activeVeryStale = sessions.create({
      learnerId,
      learningPathId: englishPathId,
      topic: "Stale abandoned session",
      status: "active",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });

    const planned = sessions.create({
      learnerId,
      learningPathId: englishPathId,
      topic: "Planned future session",
      status: "planned",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });

    const normalCompleted = sessions.create({
      learnerId,
      learningPathId: englishPathId,
      topic: "Normally finished session",
      status: "active",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });

    const disconnectedSession = sessions.create({
      learnerId,
      learningPathId: englishPathId,
      topic: "Unexpectedly disconnected session",
      status: "active",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });

    // Normal completion and unexpected disconnect assign server-owned endReason values
    currentNow = new Date("2026-12-18T10:00:30.000Z");
    const completedUpdated = sessions.update(normalCompleted.id, {
      status: "completed",
    })!;
    assert.equal(completedUpdated.status, "completed");
    assert.equal(completedUpdated.endReason, "normal_completion");
    assert.equal(completedUpdated.endedAt, "2026-12-18T10:00:30.000Z");

    const cancelledUpdated = sessions.update(disconnectedSession.id, {
      status: "cancelled",
    })!;
    assert.equal(cancelledUpdated.status, "cancelled");
    assert.equal(cancelledUpdated.endReason, "unexpected_disconnect");
    assert.equal(cancelledUpdated.endedAt, "2026-12-18T10:00:30.000Z");

    // Heartbeat rejects missing and non-active sessions
    assert.throws(
      () => sessions.recordHeartbeat("00000000-0000-4000-8000-000000000000"),
      NotFoundError,
    );
    assert.throws(() => sessions.recordHeartbeat(planned.id), ConflictError);
    assert.throws(
      () => sessions.recordHeartbeat(normalCompleted.id),
      ConflictError,
    );
    assert.throws(
      () => sessions.recordHeartbeat(disconnectedSession.id),
      ConflictError,
    );

    // Heartbeat updates activeFresh at 10:01:00.001Z (so at 10:03:00.000Z it is 119.999s old -> still active)
    currentNow = new Date("2026-12-18T10:01:00.001Z");
    const hbFresh = sessions.recordHeartbeat(activeFresh.id);
    assert.deepEqual(hbFresh, {
      id: activeFresh.id,
      status: "active",
      lastActivityAt: "2026-12-18T10:01:00.001Z",
    });
    assert.equal(readLastActivity(activeFresh.id), "2026-12-18T10:01:00.001Z");

    // Heartbeat updates activeExactCutoff at 10:01:00.000Z (so at 10:03:00.000Z it is exactly 120.000s old -> recovered)
    currentNow = new Date("2026-12-18T10:01:00.000Z");
    sessions.recordHeartbeat(activeExactCutoff.id);

    // activeVeryStale stays at 10:00:00.000Z (180s old at 10:03:00.000Z -> recovered)
    currentNow = new Date("2026-12-18T10:03:00.000Z");
    const recovery = sessions.recoverStaleActiveSessions();
    assert.equal(recovery.recoveredCount, 2);
    assert.equal(recovery.recoveredAt, "2026-12-18T10:03:00.000Z");
    assert.equal(recovery.staleCutoff, "2026-12-18T10:01:00.000Z");

    // 1. Session newer than cutoff (119.999s old) remains active
    const freshAfter = sessions.findById(activeFresh.id)!;
    assert.equal(freshAfter.status, "active");
    assert.equal(freshAfter.endReason, null);
    assert.equal(freshAfter.endedAt, null);

    // 2. Session exactly at cutoff (120.000s old) is recovered cleanly
    const exactAfter = sessions.findById(activeExactCutoff.id)!;
    assert.equal(exactAfter.status, "cancelled");
    assert.equal(exactAfter.endReason, "stale_recovery");
    assert.equal(exactAfter.endedAt, recovery.recoveredAt);
    assert.equal(exactAfter.updatedAt, recovery.recoveredAt);

    // 3. Stale session older than cutoff is recovered cleanly with identical timestamps
    const staleAfter = sessions.findById(activeVeryStale.id)!;
    assert.equal(staleAfter.status, "cancelled");
    assert.equal(staleAfter.endReason, "stale_recovery");
    assert.equal(staleAfter.endedAt, recovery.recoveredAt);
    assert.equal(staleAfter.updatedAt, recovery.recoveredAt);

    // 4. Planned, completed, and previously cancelled sessions remain completely untouched
    assert.deepEqual(sessions.findById(planned.id), planned);
    assert.deepEqual(sessions.findById(normalCompleted.id), completedUpdated);
    assert.deepEqual(
      sessions.findById(disconnectedSession.id),
      cancelledUpdated,
    );

    // 5. Heartbeat on a recovered session is now rejected with 409 Conflict
    assert.throws(
      () => sessions.recordHeartbeat(activeVeryStale.id),
      ConflictError,
    );

    // 6. Repeated sweep at the same clock recovers 0 sessions
    const secondSweep = sessions.recoverStaleActiveSessions();
    assert.equal(secondSweep.recoveredCount, 0);
  } finally {
    closeDatabase(db);
  }
});

test("POST /api/sessions/:id/heartbeat, server-assigned endReason on PATCH, and startup recovery on app.listen()", async () => {
  const db = openDatabase(":memory:");
  runMigrations(db);
  const { learnerId, englishPathId } = seedLearnerWithConfiguredPath(db);

  // Pre-seed one stale active session and one fresh active session before building app
  let currentNow = new Date("2026-12-18T11:00:00.000Z");
  const preSessions = new PracticeSessionRepository(
    db,
    () => new Date(currentNow.getTime()),
  );
  const staleBeforeStart = preSessions.create({
    learnerId,
    learningPathId: englishPathId,
    topic: "Abandoned before restart",
    status: "active",
    targetLanguage: "English",
    supportLanguage: "Spanish",
    cefrLevel: "B1",
    correctionMode: "important-mistakes-only",
  });

  currentNow = new Date("2026-12-18T11:02:00.000Z");
  const freshBeforeStart = preSessions.create({
    learnerId,
    learningPathId: englishPathId,
    topic: "Recently active before restart",
    status: "active",
    targetLanguage: "English",
    supportLanguage: "Spanish",
    cefrLevel: "B1",
    correctionMode: "important-mistakes-only",
  });

  // Boot app at 11:03:00Z -> staleBeforeStart is 180s old (recovered), freshBeforeStart is 60s old (kept active)
  currentNow = new Date("2026-12-18T11:03:00.000Z");
  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    nowProvider: () => new Date(currentNow.getTime()),
  });

  try {
    // app.ready() alone must NOT run startup recovery before socket acquisition
    await app.ready();
    const beforeListenRes = await app.inject({
      method: "GET",
      url: `/api/sessions/${staleBeforeStart.id}`,
    });
    assert.equal(beforeListenRes.statusCode, 200);
    assert.equal((beforeListenRes.json().data as PracticeSession).status, "active");

    await app.listen({ host: "127.0.0.1", port: 0 });

    // Startup recovery sweep ran automatically on app.listen()
    const staleRes = await app.inject({
      method: "GET",
      url: `/api/sessions/${staleBeforeStart.id}`,
    });
    assert.equal(staleRes.statusCode, 200);
    const staleSession = staleRes.json().data as PracticeSession;
    assert.equal(staleSession.status, "cancelled");
    assert.equal(staleSession.endReason, "stale_recovery");
    assert.equal(staleSession.endedAt, "2026-12-18T11:03:00.000Z");

    const freshRes = await app.inject({
      method: "GET",
      url: `/api/sessions/${freshBeforeStart.id}`,
    });
    assert.equal(freshRes.statusCode, 200);
    assert.equal((freshRes.json().data as PracticeSession).status, "active");

    // Heartbeat endpoint requires no request body and uses server clock
    currentNow = new Date("2026-12-18T11:03:30.000Z");
    const hbOkRes = await app.inject({
      method: "POST",
      url: `/api/sessions/${freshBeforeStart.id}/heartbeat`,
    });
    assert.equal(hbOkRes.statusCode, 200);
    assert.deepEqual(hbOkRes.json().data as PracticeSessionHeartbeatResponse, {
      id: freshBeforeStart.id,
      status: "active",
      lastActivityAt: "2026-12-18T11:03:30.000Z",
    });

    // Missing session -> 404
    const hbMissingRes = await app.inject({
      method: "POST",
      url: "/api/sessions/00000000-0000-4000-8000-000000000000/heartbeat",
    });
    assert.equal(hbMissingRes.statusCode, 404);
    assert.equal(hbMissingRes.json().error.code, "NOT_FOUND");

    // Non-active (recovered) session -> 409
    const hbRecoveredRes = await app.inject({
      method: "POST",
      url: `/api/sessions/${staleBeforeStart.id}/heartbeat`,
    });
    assert.equal(hbRecoveredRes.statusCode, 409);
    assert.equal(hbRecoveredRes.json().error.code, "CONFLICT");

    // Existing session creation and normal completion ignore client-supplied endReason
    const learnerRes = await app.inject({
      method: "POST",
      url: "/api/learners",
      payload: { displayName: "Lucia", supportLanguage: "Spanish" },
    });
    const lucia = learnerRes.json().data as LearnerProfileWithPaths;
    const luciaEnglish = lucia.learningPaths.find(
      (path) => path.targetLanguage === "English",
    )!;
    await app.inject({
      method: "PATCH",
      url: `/api/learners/${lucia.id}/paths/${luciaEnglish.id}`,
      payload: { cefrLevel: "A2" },
    });

    const createdRes = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId: lucia.id,
        learningPathId: luciaEnglish.id,
        topic: "Ordering lunch",
        status: "active",
      },
    });
    assert.equal(createdRes.statusCode, 201);
    const created = createdRes.json().data as PracticeSession;
    assert.equal(created.endReason, null);

    // Stop flow sets server-owned normal_completion even if client tries to spoof endReason
    const completedRes = await app.inject({
      method: "PATCH",
      url: `/api/sessions/${created.id}`,
      payload: {
        status: "completed",
        endReason: "stale_recovery",
      },
    });
    assert.equal(completedRes.statusCode, 200);
    const completed = completedRes.json().data as PracticeSession;
    assert.equal(completed.status, "completed");
    assert.equal(completed.endReason, "normal_completion");

    // Heartbeat on completed session -> 409
    const hbCompletedRes = await app.inject({
      method: "POST",
      url: `/api/sessions/${created.id}/heartbeat`,
    });
    assert.equal(hbCompletedRes.statusCode, 409);

    // Unexpected-disconnect flow sets server-owned unexpected_disconnect
    const cancelledRes = await app.inject({
      method: "PATCH",
      url: `/api/sessions/${freshBeforeStart.id}`,
      payload: { status: "cancelled" },
    });
    assert.equal(cancelledRes.statusCode, 200);
    const cancelled = cancelledRes.json().data as PracticeSession;
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.endReason, "unexpected_disconnect");
  } finally {
    await app.close();
    closeDatabase(db);
  }
});

test("session recovery worker sweeps on listen (not ready), schedules unrefed 30s interval, catches sweep errors, and clears timer on Fastify close", async () => {
  const app = Fastify({ logger: false });
  let sweepCalls = 0;
  let shouldThrow = false;
  let scheduledIntervalMs: number | null = null;
  let scheduledCallback: (() => void) | null = null;
  let unrefCalled = false;
  let clearedHandle: IntervalTimerHandle | null = null;
  const fakeHandle: IntervalTimerHandle = {
    unref() {
      unrefCalled = true;
    },
  };

  const worker = registerSessionRecoveryWorker(app, {
    sessions: {
      recoverStaleActiveSessions(staleTimeoutMs) {
        assert.equal(staleTimeoutMs, SESSION_STALE_TIMEOUT_MS);
        sweepCalls += 1;
        if (shouldThrow) {
          throw new Error("Simulated transient SQLite error");
        }
        return {
          recoveredCount: 1,
          recoveredAt: "2026-12-18T12:00:00.000Z",
          staleCutoff: "2026-12-18T11:58:00.000Z",
        };
      },
    },
    setIntervalFn(callback, intervalMs) {
      scheduledCallback = callback;
      scheduledIntervalMs = intervalMs;
      return fakeHandle;
    },
    clearIntervalFn(handle) {
      clearedHandle = handle;
    },
  });

  assert.equal(worker.isTimerActive(), false);
  await app.ready();
  assert.equal(sweepCalls, 0);
  assert.equal(worker.isTimerActive(), false);

  await app.listen({ host: "127.0.0.1", port: 0 });

  // Listen ran initial sweep and started unrefed 30s interval
  assert.equal(sweepCalls, 1);
  assert.equal(scheduledIntervalMs, SESSION_RECOVERY_SWEEP_INTERVAL_MS);
  assert.equal(unrefCalled, true);
  assert.equal(worker.isTimerActive(), true);
  assert.ok(scheduledCallback);

  // Periodic tick executes sweep
  (scheduledCallback as () => void)();
  assert.equal(sweepCalls, 2);

  // Sweep error is caught without crashing process
  shouldThrow = true;
  assert.doesNotThrow(() => {
    (scheduledCallback as () => void)();
  });
  assert.equal(sweepCalls, 3);

  // Fastify close clears interval and suppresses late callbacks
  await app.close();
  assert.equal(clearedHandle, fakeHandle);
  assert.equal(worker.isTimerActive(), false);

  shouldThrow = false;
  (scheduledCallback as () => void)();
  assert.equal(sweepCalls, 3);
});

test("terminal sessions reject status transitions with 409, allow idempotent same-status and metadata updates, and preserve historical null endReason", async () => {
  const db = openDatabase(":memory:");
  runMigrations(db);
  const { learnerId, englishPathId } = seedLearnerWithConfiguredPath(db);

  let currentNow = new Date("2026-12-18T14:00:00.000Z");
  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    nowProvider: () => new Date(currentNow.getTime()),
  });

  try {
    await app.ready();

    // Create 3 active sessions at 14:00:00Z
    const createActive = async (topic: string): Promise<PracticeSession> => {
      const res = await app.inject({
        method: "POST",
        url: "/api/sessions",
        payload: {
          learnerId,
          learningPathId: englishPathId,
          topic,
          status: "active",
        },
      });
      assert.equal(res.statusCode, 201);
      return res.json().data as PracticeSession;
    };

    const staleSession = await createActive("Stale recovered session");
    const completedSession = await createActive("Normally completed session");
    const disconnectedSession = await createActive("Disconnected session");

    // 1. Recover staleSession at 14:03:00Z -> cancelled / stale_recovery
    currentNow = new Date("2026-12-18T14:03:00.000Z");
    const repo = new PracticeSessionRepository(
      db,
      () => new Date(currentNow.getTime()),
    );
    // Complete and disconnect the other two first at 14:01:00Z
    currentNow = new Date("2026-12-18T14:01:00.000Z");
    const completedRes = await app.inject({
      method: "PATCH",
      url: `/api/sessions/${completedSession.id}`,
      payload: { status: "completed" },
    });
    assert.equal(completedRes.statusCode, 200);
    const completedState = completedRes.json().data as PracticeSession;
    assert.equal(completedState.endReason, "normal_completion");

    const disconnectedRes = await app.inject({
      method: "PATCH",
      url: `/api/sessions/${disconnectedSession.id}`,
      payload: { status: "cancelled" },
    });
    assert.equal(disconnectedRes.statusCode, 200);
    const disconnectedState = disconnectedRes.json().data as PracticeSession;
    assert.equal(disconnectedState.endReason, "unexpected_disconnect");

    // Recover remaining active staleSession at 14:03:00Z
    currentNow = new Date("2026-12-18T14:03:00.000Z");
    const recovery = repo.recoverStaleActiveSessions();
    assert.equal(recovery.recoveredCount, 1);
    const staleAfterRecovery = repo.findById(staleSession.id)!;
    assert.equal(staleAfterRecovery.status, "cancelled");
    assert.equal(staleAfterRecovery.endReason, "stale_recovery");
    assert.equal(staleAfterRecovery.endedAt, "2026-12-18T14:03:00.000Z");

    // 2. Delayed browser Stop attempting cancelled/stale_recovery -> completed MUST fail with 409
    currentNow = new Date("2026-12-18T14:04:00.000Z");
    const delayedStopRes = await app.inject({
      method: "PATCH",
      url: `/api/sessions/${staleSession.id}`,
      payload: { status: "completed" },
    });
    assert.equal(delayedStopRes.statusCode, 409);
    assert.equal(delayedStopRes.json().error.code, "CONFLICT");

    // Stored status, end_reason, and ended_at remain unchanged after rejection
    const staleAfterRejection = repo.findById(staleSession.id)!;
    assert.equal(staleAfterRejection.status, "cancelled");
    assert.equal(staleAfterRejection.endReason, "stale_recovery");
    assert.equal(staleAfterRejection.endedAt, "2026-12-18T14:03:00.000Z");

    // 3. Normally completed session rejects transition to cancelled (409)
    const completedToCancelledRes = await app.inject({
      method: "PATCH",
      url: `/api/sessions/${completedSession.id}`,
      payload: { status: "cancelled" },
    });
    assert.equal(completedToCancelledRes.statusCode, 409);
    assert.equal(completedToCancelledRes.json().error.code, "CONFLICT");
    assert.deepEqual(repo.findById(completedSession.id), completedState);

    // 4. Unexpected-disconnect cancelled session rejects transition to completed (409)
    const disconnectedToCompletedRes = await app.inject({
      method: "PATCH",
      url: `/api/sessions/${disconnectedSession.id}`,
      payload: { status: "completed" },
    });
    assert.equal(disconnectedToCompletedRes.statusCode, 409);
    assert.equal(disconnectedToCompletedRes.json().error.code, "CONFLICT");
    assert.deepEqual(repo.findById(disconnectedSession.id), disconnectedState);

    // 5. Repeating the same terminal status is idempotent and preserves end_reason & ended_at
    const repeatStaleCancelRes = await app.inject({
      method: "PATCH",
      url: `/api/sessions/${staleSession.id}`,
      payload: { status: "cancelled", summaryNotes: "Recovered after browser crash." },
    });
    assert.equal(repeatStaleCancelRes.statusCode, 200);
    const repeatStaleCancel = repeatStaleCancelRes.json().data as PracticeSession;
    assert.equal(repeatStaleCancel.status, "cancelled");
    assert.equal(repeatStaleCancel.endReason, "stale_recovery");
    assert.equal(repeatStaleCancel.endedAt, "2026-12-18T14:03:00.000Z");
    assert.equal(
      repeatStaleCancel.summaryNotes,
      "Recovered after browser crash.",
    );

    const repeatCompletedRes = await app.inject({
      method: "PATCH",
      url: `/api/sessions/${completedSession.id}`,
      payload: { status: "completed" },
    });
    assert.equal(repeatCompletedRes.statusCode, 200);
    assert.equal(
      (repeatCompletedRes.json().data as PracticeSession).endReason,
      "normal_completion",
    );

    // 6. Historical terminal row with null end_reason keeps null on same-status and metadata-only updates
    const historicalId = "11111111-2222-4333-8444-555555555555";
    db.prepare(
      `INSERT INTO practice_sessions (
        id, learner_id, learning_path_id, topic, status, end_reason,
        target_language, support_language, cefr_level, correction_mode,
        summary_notes, started_at, ended_at, last_activity_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'Legacy session', 'completed', NULL,
        'English', 'Spanish', 'B1', 'important-mistakes-only',
        NULL, '2026-11-01T10:00:00.000Z', '2026-11-01T10:20:00.000Z',
        '2026-11-01T10:20:00.000Z', '2026-11-01T10:00:00.000Z', '2026-11-01T10:20:00.000Z')`,
    ).run(historicalId, learnerId, englishPathId);

    const histMetadataRes = await app.inject({
      method: "PATCH",
      url: `/api/sessions/${historicalId}`,
      payload: { summaryNotes: "Updated note on legacy session" },
    });
    assert.equal(histMetadataRes.statusCode, 200);
    assert.equal(
      (histMetadataRes.json().data as PracticeSession).endReason,
      null,
    );

    const histRepeatStatusRes = await app.inject({
      method: "PATCH",
      url: `/api/sessions/${historicalId}`,
      payload: { status: "completed" },
    });
    assert.equal(histRepeatStatusRes.statusCode, 200);
    assert.equal(
      (histRepeatStatusRes.json().data as PracticeSession).endReason,
      null,
    );

    const histInvalidTransitionRes = await app.inject({
      method: "PATCH",
      url: `/api/sessions/${historicalId}`,
      payload: { status: "cancelled" },
    });
    assert.equal(histInvalidTransitionRes.statusCode, 409);
  } finally {
    await app.close();
    closeDatabase(db);
  }
});

test("planned session transitioned to active refreshes last_activity_at to server time and avoids immediate stale recovery", () => {
  const db = openDatabase(":memory:");
  try {
    runMigrations(db);
    const { learnerId, englishPathId } = seedLearnerWithConfiguredPath(db);

    let currentNow = new Date("2026-12-18T15:00:00.000Z");
    const sessions = new PracticeSessionRepository(
      db,
      () => new Date(currentNow.getTime()),
    );

    const readLastActivity = (id: string): string =>
      (
        db
          .prepare("SELECT last_activity_at FROM practice_sessions WHERE id = ?")
          .get(id) as { last_activity_at: string }
      ).last_activity_at;

    // Create a planned session at 15:00:00Z
    const planned = sessions.create({
      learnerId,
      learningPathId: englishPathId,
      topic: "Later conversation",
      status: "planned",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });
    assert.equal(readLastActivity(planned.id), "2026-12-18T15:00:00.000Z");

    // 10 minutes later (15:10:00Z), transition planned -> active
    currentNow = new Date("2026-12-18T15:10:00.000Z");
    const activated = sessions.update(planned.id, { status: "active" })!;
    assert.equal(activated.status, "active");
    assert.equal(activated.endReason, null);
    assert.equal(activated.updatedAt, "2026-12-18T15:10:00.000Z");
    assert.equal(readLastActivity(planned.id), "2026-12-18T15:10:00.000Z");

    // Immediate stale recovery sweep MUST NOT recover the newly activated session
    const immediateSweep = sessions.recoverStaleActiveSessions();
    assert.equal(immediateSweep.recoveredCount, 0);
    assert.equal(sessions.findById(planned.id)?.status, "active");

    // Metadata-only update and repeated active -> active update MUST NOT refresh last_activity_at
    currentNow = new Date("2026-12-18T15:11:00.000Z");
    sessions.update(planned.id, { topic: "Later conversation (edited)" });
    assert.equal(readLastActivity(planned.id), "2026-12-18T15:10:00.000Z");

    currentNow = new Date("2026-12-18T15:11:30.000Z");
    sessions.update(planned.id, { status: "active" });
    assert.equal(readLastActivity(planned.id), "2026-12-18T15:10:00.000Z");

    // Once 120s elapse from activation (15:12:00Z) with no heartbeats, recovery DOES recover it
    currentNow = new Date("2026-12-18T15:12:00.000Z");
    const laterSweep = sessions.recoverStaleActiveSessions();
    assert.equal(laterSweep.recoveredCount, 1);
    const recovered = sessions.findById(planned.id)!;
    assert.equal(recovered.status, "cancelled");
    assert.equal(recovered.endReason, "stale_recovery");
  } finally {
    closeDatabase(db);
  }
});
