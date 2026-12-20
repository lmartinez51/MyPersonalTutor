import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  FinalizePracticeSessionResponse,
  LearnerProfileWithPaths,
  LearningObservation,
  PracticeSession,
  SessionLearningAnalysisJob,
} from "@mypersonaltutor/shared";
import { buildApp } from "../src/app.js";
import { closeDatabase, openDatabase } from "../src/database/connection.js";
import { runMigrations } from "../src/database/migrations/index.js";
import {
  ANALYSIS_MAX_MESSAGE_CHARS,
  ANALYSIS_MAX_TRANSCRIPT_CHARS,
  ANALYSIS_MAX_TRANSCRIPT_MESSAGES,
  SessionAnalysisJobRepository,
} from "../src/database/repositories/session-analysis-job.repository.js";
import { ConflictError } from "../src/plugins/error-handler.js";
import type {
  LearningAnalysisInput,
  LearningAnalysisProposal,
  LearningAnalysisProvider,
} from "../src/modules/analysis/types.js";

async function waitForTerminalAnalysis(
  app: ReturnType<typeof buildApp>,
  sessionId: string,
  timeoutMs = 3000,
): Promise<SessionLearningAnalysisJob> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await app.inject({
      method: "GET",
      url: `/api/sessions/${sessionId}/analysis`,
    });
    assert.equal(res.statusCode, 200);
    const job = (res.json() as { data: SessionLearningAnalysisJob }).data;
    if (
      job.status === "completed" ||
      job.status === "failed" ||
      job.status === "skipped"
    ) {
      return job;
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error("Timed out waiting for analysis job to reach terminal state");
}

async function setupLearnerAndActiveSession(
  app: ReturnType<typeof buildApp>,
  topic = "Cafe ordering",
) {
  const learnerRes = await app.inject({
    method: "POST",
    url: "/api/learners",
    payload: { displayName: "Mateo", supportLanguage: "Spanish" },
  });
  assert.equal(learnerRes.statusCode, 201);
  const learner = (learnerRes.json() as { data: LearnerProfileWithPaths }).data;
  const englishPath = learner.learningPaths.find(
    (p) => p.targetLanguage === "English",
  )!;
  await app.inject({
    method: "PATCH",
    url: `/api/learners/${learner.id}/paths/${englishPath.id}`,
    payload: { cefrLevel: "B1" },
  });

  const sessionRes = await app.inject({
    method: "POST",
    url: "/api/sessions",
    payload: {
      learnerId: learner.id,
      learningPathId: englishPath.id,
      topic,
      status: "active",
    },
  });
  assert.equal(sessionRes.statusCode, 201);
  const session = (sessionRes.json() as { data: PracticeSession }).data;
  return { learner, englishPath, session };
}

test("POST /api/sessions/:id/finalize atomically completes session, enqueues analysis, generates observations asynchronously, and stays idempotent", async () => {
  const db = openDatabase(":memory:");
  runMigrations(db);

  let providerCalls = 0;
  const provider: LearningAnalysisProvider = {
    async analyzeSession(
      _input: LearningAnalysisInput,
    ): Promise<LearningAnalysisProposal> {
      providerCalls += 1;
      return {
        newObservations: [
          {
            kind: "recurring_error",
            title: "Missing third-person -s",
            description: "Drops -s in present simple statements.",
            evidenceNote: "Said 'she want coffee' during roleplay.",
          },
        ],
        evidenceForExistingObservations: [],
      };
    },
  };

  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    learningAnalysisProvider: provider,
  });

  try {
    const { learner, englishPath, session } =
      await setupLearnerAndActiveSession(app);

    const finalizeRes = await app.inject({
      method: "POST",
      url: `/api/sessions/${session.id}/finalize`,
      payload: {
        status: "completed",
        transcript: [
          { role: "assistant", text: "What would you like to order?" },
          { role: "user", text: "She want coffee please." },
        ],
      },
    });

    assert.equal(finalizeRes.statusCode, 200);
    const body = (finalizeRes.json() as { data: FinalizePracticeSessionResponse })
      .data;
    assert.equal(body.session.status, "completed");
    assert.equal(body.session.endReason, "normal_completion");
    assert.equal(body.analysis.sessionId, session.id);
    assert.equal(body.analysis.learningPathId, englishPath.id);
    assert.equal("transcriptPayload" in body.analysis, false);
    assert.equal("transcript_payload" in body.analysis, false);

    // Wait for background worker to finish
    const terminalJob = await waitForTerminalAnalysis(app, session.id);
    assert.equal(terminalJob.status, "completed");
    assert.equal(providerCalls, 1);

    // Verify GET /api/sessions/:id/analysis never exposes transcript payload
    const statusRes = await app.inject({
      method: "GET",
      url: `/api/sessions/${session.id}/analysis`,
    });
    const rawJson = statusRes.body;
    assert.equal(rawJson.includes("She want coffee"), false);
    assert.equal(rawJson.includes("transcriptPayload"), false);
    assert.equal(rawJson.includes("transcript_payload"), false);

    // Verify observation & read-only evidence are persisted and queryable
    const obsListRes = await app.inject({
      method: "GET",
      url: `/api/learners/${learner.id}/paths/${englishPath.id}/observations`,
    });
    assert.equal(obsListRes.statusCode, 200);
    const obsList = (obsListRes.json() as { data: LearningObservation[] }).data;
    assert.equal(obsList.length, 1);
    assert.equal(obsList[0]!.title, "Missing third-person -s");
    assert.equal(obsList[0]!.evidenceCount, 1);

    // Duplicate same-status finalize is idempotent and does NOT re-run analysis
    const dupFinalizeRes = await app.inject({
      method: "POST",
      url: `/api/sessions/${session.id}/finalize`,
      payload: {
        status: "completed",
        transcript: [{ role: "user", text: "Duplicate payload" }],
      },
    });
    assert.equal(dupFinalizeRes.statusCode, 200);
    assert.equal(
      (dupFinalizeRes.json() as { data: FinalizePracticeSessionResponse }).data
        .analysis.status,
      "completed",
    );
    assert.equal(providerCalls, 1);

    // Conflicting terminal status returns 409 Conflict
    const conflictRes = await app.inject({
      method: "POST",
      url: `/api/sessions/${session.id}/finalize`,
      payload: {
        status: "cancelled",
        transcript: [],
      },
    });
    assert.equal(conflictRes.statusCode, 409);
    assert.equal(conflictRes.json().error.code, "CONFLICT");
  } finally {
    await app.close();
    closeDatabase(db);
  }
});

test("POST /api/sessions/:id/finalize supports cancelled unexpected_disconnect, empty transcripts, stale-recovery sessions, and oversized transcripts", async () => {
  const db = openDatabase(":memory:");
  runMigrations(db);

  let providerCalls = 0;
  const provider: LearningAnalysisProvider = {
    async analyzeSession(): Promise<LearningAnalysisProposal> {
      providerCalls += 1;
      return { newObservations: [], evidenceForExistingObservations: [] };
    },
  };

  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    learningAnalysisProvider: provider,
  });

  try {
    // 1. Unexpected disconnect (cancelled) with transcript -> endReason unexpected_disconnect & analyzed
    const f1 = await setupLearnerAndActiveSession(app, "Interrupted session");
    const cancelRes = await app.inject({
      method: "POST",
      url: `/api/sessions/${f1.session.id}/finalize`,
      payload: {
        status: "cancelled",
        transcript: [
          { role: "user", text: "I was saying something before dropping." },
        ],
      },
    });
    assert.equal(cancelRes.statusCode, 200);
    const cancelBody = (
      cancelRes.json() as { data: FinalizePracticeSessionResponse }
    ).data;
    assert.equal(cancelBody.session.status, "cancelled");
    assert.equal(cancelBody.session.endReason, "unexpected_disconnect");
    const cancelTerminal = await waitForTerminalAnalysis(app, f1.session.id);
    assert.equal(cancelTerminal.status, "completed");
    assert.equal(providerCalls, 1);

    // 2. Empty transcript -> finalizes cleanly with status = skipped, provider not called
    const sEmpty = (
      await app.inject({
        method: "POST",
        url: "/api/sessions",
        payload: {
          learnerId: f1.learner.id,
          learningPathId: f1.englishPath.id,
          topic: "Silent session",
          status: "active",
        },
      })
    ).json() as { data: PracticeSession };

    const emptyRes = await app.inject({
      method: "POST",
      url: `/api/sessions/${sEmpty.data.id}/finalize`,
      payload: { status: "completed", transcript: [] },
    });
    assert.equal(emptyRes.statusCode, 200);
    const emptyBody = (
      emptyRes.json() as { data: FinalizePracticeSessionResponse }
    ).data;
    assert.equal(emptyBody.session.status, "completed");
    assert.equal(emptyBody.analysis.status, "skipped");
    assert.equal(providerCalls, 1);

    // 3. Stale-recovery session -> already cancelled by stale_recovery; re-finalizing as cancelled does not analyze it
    const sStale = (
      await app.inject({
        method: "POST",
        url: "/api/sessions",
        payload: {
          learnerId: f1.learner.id,
          learningPathId: f1.englishPath.id,
          topic: "Stale session",
          status: "active",
        },
      })
    ).json() as { data: PracticeSession };
    db.prepare(
      `UPDATE practice_sessions
       SET status = 'cancelled', end_reason = 'stale_recovery', ended_at = updated_at
       WHERE id = ?`,
    ).run(sStale.data.id);

    const staleFinalize = await app.inject({
      method: "POST",
      url: `/api/sessions/${sStale.data.id}/finalize`,
      payload: {
        status: "cancelled",
        transcript: [{ role: "user", text: "Late client message" }],
      },
    });
    assert.equal(staleFinalize.statusCode, 200);
    const staleBody = (
      staleFinalize.json() as { data: FinalizePracticeSessionResponse }
    ).data;
    assert.equal(staleBody.session.endReason, "stale_recovery");
    assert.equal(staleBody.analysis.status, "skipped");
    assert.equal(providerCalls, 1);

    // 4. Oversized transcript (>400 messages, >4000 chars/msg, or >100000 total chars) ->
    // finalizes session cleanly with skipped / transcript_too_large and stores NULL payload
    const oversizedCases = [
      Array.from({ length: ANALYSIS_MAX_TRANSCRIPT_MESSAGES + 1 }, (_, i) => ({
        role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
        text: "short",
      })),
      [
        {
          role: "user" as const,
          text: "x".repeat(ANALYSIS_MAX_MESSAGE_CHARS + 1),
        },
      ],
      Array.from(
        {
          length: Math.ceil((ANALYSIS_MAX_TRANSCRIPT_CHARS + 1) / 3000),
        },
        () => ({
          role: "user" as const,
          text: "y".repeat(3000),
        }),
      ),
    ];

    for (const oversizedTranscript of oversizedCases) {
      const sBig = (
        await app.inject({
          method: "POST",
          url: "/api/sessions",
          payload: {
            learnerId: f1.learner.id,
            learningPathId: f1.englishPath.id,
            topic: "Oversized transcript session",
            status: "active",
          },
        })
      ).json() as { data: PracticeSession };

      const bigRes = await app.inject({
        method: "POST",
        url: `/api/sessions/${sBig.data.id}/finalize`,
        payload: {
          status: "completed",
          transcript: oversizedTranscript,
        },
      });
      assert.equal(bigRes.statusCode, 200);
      const bigBody = (
        bigRes.json() as { data: FinalizePracticeSessionResponse }
      ).data;
      assert.equal(bigBody.session.status, "completed");
      assert.equal(bigBody.analysis.status, "skipped");
      assert.equal(bigBody.analysis.errorCode, "transcript_too_large");

      const row = db
        .prepare(
          "SELECT transcript_payload FROM session_learning_analysis_jobs WHERE session_id = ?",
        )
        .get(sBig.data.id) as { transcript_payload: string | null };
      assert.equal(row.transcript_payload, null);
    }

    assert.equal(providerCalls, 1);

    // 5. GET /api/sessions/:id/analysis returns { data: null } when session exists without a job, and 404 when session is missing
    const sNoJob = (
      await app.inject({
        method: "POST",
        url: "/api/sessions",
        payload: {
          learnerId: f1.learner.id,
          learningPathId: f1.englishPath.id,
          topic: "Active without job",
          status: "active",
        },
      })
    ).json() as { data: PracticeSession };
    const missingJobRes = await app.inject({
      method: "GET",
      url: `/api/sessions/${sNoJob.data.id}/analysis`,
    });
    assert.equal(missingJobRes.statusCode, 200);
    assert.deepEqual(missingJobRes.json(), { data: null });

    const missingSessionRes = await app.inject({
      method: "GET",
      url: "/api/sessions/99999999-9999-4999-8999-999999999999/analysis",
    });
    assert.equal(missingSessionRes.statusCode, 404);
  } finally {
    await app.close();
    closeDatabase(db);
  }
});

test("POST /api/sessions/:id/finalize rejects planned sessions with 409 without mutating the session or creating a job", async () => {
  const db = openDatabase(":memory:");
  runMigrations(db);

  let providerCalls = 0;
  const provider: LearningAnalysisProvider = {
    async analyzeSession(): Promise<LearningAnalysisProposal> {
      providerCalls += 1;
      return { newObservations: [], evidenceForExistingObservations: [] };
    },
  };

  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    learningAnalysisProvider: provider,
  });

  try {
    const learnerRes = await app.inject({
      method: "POST",
      url: "/api/learners",
      payload: { displayName: "Elena", supportLanguage: "Spanish" },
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
      payload: { cefrLevel: "B1" },
    });

    const plannedRes = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId: learner.id,
        learningPathId: englishPath.id,
        topic: "Upcoming planned practice",
        status: "planned",
      },
    });
    assert.equal(plannedRes.statusCode, 201);
    const planned = (plannedRes.json() as { data: PracticeSession }).data;
    assert.equal(planned.status, "planned");

    // 1. Attempting to finalize planned session as completed -> 409 Conflict
    const completeAttempt = await app.inject({
      method: "POST",
      url: `/api/sessions/${planned.id}/finalize`,
      payload: {
        status: "completed",
        transcript: [{ role: "user", text: "Should not be accepted" }],
      },
    });
    assert.equal(completeAttempt.statusCode, 409);
    assert.equal(completeAttempt.json().error.code, "CONFLICT");

    // 2. Attempting to finalize planned session as cancelled -> 409 Conflict
    const cancelAttempt = await app.inject({
      method: "POST",
      url: `/api/sessions/${planned.id}/finalize`,
      payload: {
        status: "cancelled",
        transcript: [{ role: "user", text: "Should also be rejected" }],
      },
    });
    assert.equal(cancelAttempt.statusCode, 409);
    assert.equal(cancelAttempt.json().error.code, "CONFLICT");

    // 3. Direct repository call also throws ConflictError
    const repo = new SessionAnalysisJobRepository(db);
    assert.throws(
      () =>
        repo.finalizeSessionAndEnqueue(planned.id, {
          status: "completed",
          transcript: [{ role: "user", text: "Direct repo call" }],
        }),
      (err: unknown) => err instanceof ConflictError,
    );

    // 4. Verify practice_sessions row is completely untouched and no job row exists
    const storedRow = db
      .prepare(
        `SELECT status, end_reason, ended_at, updated_at
         FROM practice_sessions
         WHERE id = ?`,
      )
      .get(planned.id) as {
      status: string;
      end_reason: string | null;
      ended_at: string | null;
      updated_at: string;
    };
    assert.equal(storedRow.status, "planned");
    assert.equal(storedRow.end_reason, null);
    assert.equal(storedRow.ended_at, null);
    assert.equal(storedRow.updated_at, planned.updatedAt);

    const jobCount = (
      db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM session_learning_analysis_jobs
           WHERE session_id = ?`,
        )
        .get(planned.id) as { cnt: number }
    ).cnt;
    assert.equal(jobCount, 0);
    assert.equal(providerCalls, 0);
  } finally {
    await app.close();
    closeDatabase(db);
  }
});

test("POST /api/sessions/:id/finalize returns the existing job idempotently when a client retries after an ambiguous failure", async () => {
  const db = openDatabase(":memory:");
  runMigrations(db);

  let providerCalls = 0;
  const provider: LearningAnalysisProvider = {
    async analyzeSession(): Promise<LearningAnalysisProposal> {
      providerCalls += 1;
      return {
        newObservations: [
          {
            kind: "demonstrated_strength",
            title: "Natural turn-taking",
            description: "Maintained smooth conversational flow.",
            evidenceNote: "Answered follow-up questions clearly.",
          },
        ],
        evidenceForExistingObservations: [],
      };
    },
  };

  const app = buildApp({
    database: db,
    databasePath: ":memory:",
    logger: false,
    learningAnalysisProvider: provider,
  });

  try {
    const { session } = await setupLearnerAndActiveSession(
      app,
      "Ambiguous retry topic",
    );
    const payload = {
      status: "cancelled" as const,
      transcript: [
        { role: "assistant" as const, text: "How do you get to work?" },
        { role: "user" as const, text: "I take the train every morning." },
      ],
    };

    // First request succeeds server-side (simulating response lost on wire before client sees it)
    const firstRes = await app.inject({
      method: "POST",
      url: `/api/sessions/${session.id}/finalize`,
      payload,
    });
    assert.equal(firstRes.statusCode, 200);
    const firstBody = (
      firstRes.json() as { data: FinalizePracticeSessionResponse }
    ).data;
    assert.equal(firstBody.session.status, "cancelled");
    assert.equal(firstBody.session.endReason, "unexpected_disconnect");

    // Client retries the exact same request
    const retryRes = await app.inject({
      method: "POST",
      url: `/api/sessions/${session.id}/finalize`,
      payload,
    });
    assert.equal(retryRes.statusCode, 200);
    const retryBody = (
      retryRes.json() as { data: FinalizePracticeSessionResponse }
    ).data;

    assert.equal(retryBody.session.status, "cancelled");
    assert.equal(retryBody.session.endReason, "unexpected_disconnect");
    assert.equal(retryBody.analysis.sessionId, firstBody.analysis.sessionId);
    assert.equal(retryBody.analysis.createdAt, firstBody.analysis.createdAt);

    const terminal = await waitForTerminalAnalysis(app, session.id);
    assert.equal(terminal.status, "completed");
    assert.equal(providerCalls, 1);

    const jobCount = (
      db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM session_learning_analysis_jobs
           WHERE session_id = ?`,
        )
        .get(session.id) as { cnt: number }
    ).cnt;
    assert.equal(jobCount, 1);
  } finally {
    await app.close();
    closeDatabase(db);
  }
});

