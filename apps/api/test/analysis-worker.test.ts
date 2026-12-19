import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionTranscriptMessage } from "@mypersonaltutor/shared";
import { closeDatabase, openDatabase } from "../src/database/connection.js";
import { runMigrations } from "../src/database/migrations/index.js";
import { LearnerProfileRepository } from "../src/database/repositories/learner-profile.repository.js";
import { LearningObservationRepository } from "../src/database/repositories/learning-observation.repository.js";
import { LearningPathRepository } from "../src/database/repositories/learning-path.repository.js";
import { PracticeSessionRepository } from "../src/database/repositories/practice-session.repository.js";
import {
  ANALYSIS_LEASE_MS,
  ANALYSIS_PAYLOAD_TTL_MS,
  SessionAnalysisJobRepository,
} from "../src/database/repositories/session-analysis-job.repository.js";
import {
  LearningAnalysisProviderError,
  type LearningAnalysisInput,
  type LearningAnalysisProposal,
  type LearningAnalysisProvider,
} from "../src/modules/analysis/types.js";
import { SessionLearningAnalysisWorker } from "../src/modules/analysis/worker.js";

const SAMPLE_TRANSCRIPT: SessionTranscriptMessage[] = [
  { role: "assistant", text: "Tell me about your morning routine." },
  { role: "user", text: "Usually she wake up early and make coffee." },
];

function createFixture(initialIso = "2026-12-18T10:00:00.000Z") {
  let currentMs = Date.parse(initialIso);
  const nowProvider = () => new Date(currentMs);
  const advanceMs = (ms: number) => {
    currentMs += ms;
  };

  const db = openDatabase(":memory:");
  runMigrations(db);

  const learners = new LearnerProfileRepository(db, nowProvider);
  const paths = new LearningPathRepository(db, nowProvider);
  const sessions = new PracticeSessionRepository(db, nowProvider);
  const observations = new LearningObservationRepository(db, nowProvider);
  const jobs = new SessionAnalysisJobRepository(db, nowProvider);

  const learner = learners.createWithInitialPaths({
    displayName: "Mateo",
    supportLanguage: "Spanish",
  });
  const englishPath = learner.learningPaths.find(
    (p) => p.targetLanguage === "English",
  )!;
  const portuguesePath = learner.learningPaths.find(
    (p) => p.targetLanguage === "Portuguese",
  )!;
  paths.updateForLearner(learner.id, englishPath.id, { cefrLevel: "B1" });
  paths.updateForLearner(learner.id, portuguesePath.id, { cefrLevel: "A2" });

  const createActiveSession = (
    learningPathId: string,
    targetLanguage: string,
    topic = "Daily routine",
  ) =>
    sessions.create({
      learnerId: learner.id,
      learningPathId,
      topic,
      status: "active",
      targetLanguage,
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    });

  return {
    db,
    nowProvider,
    advanceMs,
    learners,
    paths,
    sessions,
    observations,
    jobs,
    learner,
    englishPath,
    portuguesePath,
    createActiveSession,
  };
}

function getRawTranscriptPayload(
  db: ReturnType<typeof openDatabase>,
  sessionId: string,
): string | null {
  const row = db
    .prepare(
      "SELECT transcript_payload FROM session_learning_analysis_jobs WHERE session_id = ?",
    )
    .get(sessionId) as { transcript_payload: string | null } | undefined;
  return row?.transcript_payload ?? null;
}

test("worker creates new observations, appends evidence to existing active observations, clears transcript, and avoids duplicates", async () => {
  const fixture = createFixture();
  try {
    const existingActive = fixture.observations.create({
      learningPathId: fixture.englishPath.id,
      kind: "recurring_error",
      title: "Omitting third-person -s",
      description: "Drops -s in present simple.",
    });

    const session = fixture.createActiveSession(
      fixture.englishPath.id,
      "English",
    );
    const finalized = fixture.jobs.finalizeSessionAndEnqueue(session.id, {
      status: "completed",
      transcript: SAMPLE_TRANSCRIPT,
    });
    assert.equal(finalized.analysis.status, "queued");
    assert.notEqual(getRawTranscriptPayload(fixture.db, session.id), null);

    let capturedInput: LearningAnalysisInput | null = null;
    const provider: LearningAnalysisProvider = {
      async analyzeSession(input): Promise<LearningAnalysisProposal> {
        capturedInput = input;
        return {
          newObservations: [
            {
              kind: "demonstrated_strength",
              title: "Clear routine sequencing",
              description: "Connected morning activities smoothly.",
              evidenceNote: "Described morning steps clearly.",
            },
          ],
          evidenceForExistingObservations: [
            {
              observationId: existingActive.id,
              evidenceNote: "Said 'she wake up' instead of 'she wakes up'.",
            },
          ],
        };
      },
    };

    const worker = new SessionLearningAnalysisWorker({
      jobs: fixture.jobs,
      observations: fixture.observations,
      provider,
    });

    const processed = await worker.processNext();
    assert.equal(processed, true);
    assert.ok(capturedInput);
    assert.equal(
      (capturedInput as LearningAnalysisInput).existingObservations.length,
      1,
    );

    // Job is completed and transcript payload is immediately deleted
    const completedJob = fixture.jobs.findBySessionId(session.id)!;
    assert.equal(completedJob.status, "completed");
    assert.equal(completedJob.attemptCount, 1);
    assert.notEqual(completedJob.completedAt, null);
    assert.equal(getRawTranscriptPayload(fixture.db, session.id), null);

    // Observations & evidence persisted accurately
    const allObs = fixture.observations.listByPath(fixture.englishPath.id, {
      status: "all",
    });
    assert.equal(allObs.length, 2);
    const updatedExisting = allObs.find((o) => o.id === existingActive.id)!;
    const createdNew = allObs.find((o) => o.id !== existingActive.id)!;
    assert.equal(updatedExisting.evidenceCount, 1);
    assert.equal(createdNew.status, "active");
    assert.equal(createdNew.kind, "demonstrated_strength");
    assert.equal(createdNew.evidenceCount, 1);

    const existingEvidence = fixture.observations.listEvidenceForObservation(
      fixture.englishPath.id,
      existingActive.id,
    );
    assert.equal(existingEvidence.length, 1);
    assert.equal(existingEvidence[0]!.sessionId, session.id);

    // Re-running worker finds nothing to duplicate
    assert.equal(await worker.processNext(), false);
    assert.equal(
      fixture.observations.listByPath(fixture.englishPath.id, { status: "all" })
        .length,
      2,
    );
  } finally {
    closeDatabase(fixture.db);
  }
});

test("worker handles empty proposals cleanly without creating observations", async () => {
  const fixture = createFixture();
  try {
    const session = fixture.createActiveSession(
      fixture.englishPath.id,
      "English",
    );
    fixture.jobs.finalizeSessionAndEnqueue(session.id, {
      status: "completed",
      transcript: SAMPLE_TRANSCRIPT,
    });

    const worker = new SessionLearningAnalysisWorker({
      jobs: fixture.jobs,
      observations: fixture.observations,
      provider: {
        async analyzeSession() {
          return { newObservations: [], evidenceForExistingObservations: [] };
        },
      },
    });

    await worker.processNext();

    const job = fixture.jobs.findBySessionId(session.id)!;
    assert.equal(job.status, "completed");
    assert.equal(getRawTranscriptPayload(fixture.db, session.id), null);
    assert.equal(
      fixture.observations.listByPath(fixture.englishPath.id, { status: "all" })
        .length,
      0,
    );
  } finally {
    closeDatabase(fixture.db);
  }
});

test("invalid, cross-path, or non-active observation IDs fail atomically with zero partial writes and cleared transcript", async () => {
  const fixture = createFixture();
  try {
    const resolvedObs = fixture.observations.create({
      learningPathId: fixture.englishPath.id,
      kind: "recurring_error",
      title: "Already resolved error",
      description: "Mastered previously.",
    });
    fixture.observations.updateForPath(fixture.englishPath.id, resolvedObs.id, {
      status: "resolved",
    });

    const archivedObs = fixture.observations.create({
      learningPathId: fixture.englishPath.id,
      kind: "demonstrated_strength",
      title: "Archived strength",
      description: "Archived.",
    });
    fixture.observations.updateForPath(fixture.englishPath.id, archivedObs.id, {
      status: "archived",
    });

    const ptObs = fixture.observations.create({
      learningPathId: fixture.portuguesePath.id,
      kind: "recurring_error",
      title: "Ser vs estar",
      description: "Portuguese path only.",
    });

    const invalidTargetIds = [
      "99999999-9999-4999-8999-999999999999", // nonexistent
      ptObs.id, // cross-path
      resolvedObs.id, // resolved
      archivedObs.id, // archived
    ];

    for (const badId of invalidTargetIds) {
      const session = fixture.createActiveSession(
        fixture.englishPath.id,
        "English",
      );
      fixture.jobs.finalizeSessionAndEnqueue(session.id, {
        status: "completed",
        transcript: SAMPLE_TRANSCRIPT,
      });

      const worker = new SessionLearningAnalysisWorker({
        jobs: fixture.jobs,
        observations: fixture.observations,
        provider: {
          async analyzeSession() {
            return {
              newObservations: [
                {
                  kind: "learning_strategy",
                  title: "Must roll back if existing link fails",
                  description: "Should not persist when batch fails.",
                  evidenceNote: "Note",
                },
              ],
              evidenceForExistingObservations: [
                { observationId: badId, evidenceNote: "Invalid link" },
              ],
            };
          },
        },
      });

      await worker.processNext();

      const job = fixture.jobs.findBySessionId(session.id)!;
      assert.equal(job.status, "failed");
      assert.equal(job.errorCode, "INVALID_PROPOSAL");
      assert.equal(getRawTranscriptPayload(fixture.db, session.id), null);
    }

    // Confirm ZERO new observations were created across all 4 failed batches
    const remaining = fixture.observations.listByPath(fixture.englishPath.id, {
      status: "all",
    });
    assert.deepEqual(
      remaining.map((o) => o.id).sort(),
      [archivedObs.id, resolvedObs.id].sort(),
    );
  } finally {
    closeDatabase(fixture.db);
  }
});

test("worker retries retryable failures with backoff up to maxAttempts, fails fast on non-retryable errors, and clears transcript on terminal failure", async () => {
  const fixture = createFixture();
  try {
    const s1 = fixture.createActiveSession(fixture.englishPath.id, "English");
    fixture.jobs.finalizeSessionAndEnqueue(s1.id, {
      status: "completed",
      transcript: SAMPLE_TRANSCRIPT,
    });

    let retryableCalls = 0;
    const retryWorker = new SessionLearningAnalysisWorker({
      jobs: fixture.jobs,
      observations: fixture.observations,
      provider: {
        async analyzeSession() {
          retryableCalls += 1;
          throw new LearningAnalysisProviderError(
            "UPSTREAM_RATE_LIMIT",
            "Rate limited",
            true,
          );
        },
      },
    });

    // Attempts 1, 2, 3 re-queue with backoff and keep transcript for retry
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      assert.equal(await retryWorker.processNext(), true);
      const job = fixture.jobs.findBySessionId(s1.id)!;
      assert.equal(job.status, "queued");
      assert.equal(job.attemptCount, attempt);
      assert.notEqual(getRawTranscriptPayload(fixture.db, s1.id), null);

      // Immediately polling before backoff elapses claims nothing
      assert.equal(await retryWorker.processNext(), false);

      // Advance clock past backoff window
      fixture.advanceMs(10 * 60 * 1000);
    }

    // Attempt 4 hits maxAttempts (4) -> terminal failed & transcript cleared
    assert.equal(await retryWorker.processNext(), true);
    assert.equal(retryableCalls, 4);
    const failedJob = fixture.jobs.findBySessionId(s1.id)!;
    assert.equal(failedJob.status, "failed");
    assert.equal(failedJob.attemptCount, 4);
    assert.equal(failedJob.errorCode, "UPSTREAM_RATE_LIMIT");
    assert.equal(getRawTranscriptPayload(fixture.db, s1.id), null);

    // Non-retryable error fails immediately on attempt 1 and clears transcript
    const s2 = fixture.createActiveSession(fixture.englishPath.id, "English");
    fixture.jobs.finalizeSessionAndEnqueue(s2.id, {
      status: "completed",
      transcript: SAMPLE_TRANSCRIPT,
    });

    let nonRetryCalls = 0;
    const authWorker = new SessionLearningAnalysisWorker({
      jobs: fixture.jobs,
      observations: fixture.observations,
      provider: {
        async analyzeSession() {
          nonRetryCalls += 1;
          throw new LearningAnalysisProviderError(
            "UPSTREAM_AUTH_ERROR",
            "Auth rejected",
            false,
          );
        },
      },
    });

    await authWorker.processNext();
    assert.equal(nonRetryCalls, 1);
    const s2Job = fixture.jobs.findBySessionId(s2.id)!;
    assert.equal(s2Job.status, "failed");
    assert.equal(s2Job.attemptCount, 1);
    assert.equal(s2Job.errorCode, "UPSTREAM_AUTH_ERROR");
    assert.equal(getRawTranscriptPayload(fixture.db, s2.id), null);
  } finally {
    closeDatabase(fixture.db);
  }
});

test("maintenance recovers abandoned processing jobs after lease expiry, expires overdue transcripts after 24h, and cascades on session delete", async () => {
  const fixture = createFixture();
  try {
    // 1. Simulate a job abandoned in 'processing' state with an expired lease
    const s1 = fixture.createActiveSession(fixture.englishPath.id, "English");
    fixture.jobs.finalizeSessionAndEnqueue(s1.id, {
      status: "completed",
      transcript: SAMPLE_TRANSCRIPT,
    });
    const claimed = fixture.jobs.claimNextDueJob();
    assert.ok(claimed);
    assert.equal(fixture.jobs.findBySessionId(s1.id)!.status, "processing");

    // Advance past lease expiry (90s)
    fixture.advanceMs(ANALYSIS_LEASE_MS + 1000);
    const recovered = fixture.jobs.recoverAbandonedProcessingJobs();
    assert.equal(recovered.requeuedCount, 1);
    assert.equal(recovered.failedCount, 0);
    assert.equal(fixture.jobs.findBySessionId(s1.id)!.status, "queued");

    // Worker can now pick up and complete the recovered job
    const worker = new SessionLearningAnalysisWorker({
      jobs: fixture.jobs,
      observations: fixture.observations,
      provider: {
        async analyzeSession() {
          return { newObservations: [], evidenceForExistingObservations: [] };
        },
      },
    });
    assert.equal(await worker.processNext(), true);
    assert.equal(fixture.jobs.findBySessionId(s1.id)!.status, "completed");

    // 2. Simulate an overdue queued job past the 24-hour TTL
    const s2 = fixture.createActiveSession(fixture.englishPath.id, "English");
    fixture.jobs.finalizeSessionAndEnqueue(s2.id, {
      status: "completed",
      transcript: SAMPLE_TRANSCRIPT,
    });
    assert.notEqual(getRawTranscriptPayload(fixture.db, s2.id), null);

    fixture.advanceMs(ANALYSIS_PAYLOAD_TTL_MS + 1000);
    const expired = fixture.jobs.expireOverdueJobs();
    assert.equal(expired, 1);

    const expiredJob = fixture.jobs.findBySessionId(s2.id)!;
    assert.equal(expiredJob.status, "failed");
    assert.equal(expiredJob.errorCode, "PAYLOAD_EXPIRED");
    assert.equal(getRawTranscriptPayload(fixture.db, s2.id), null);

    // 3. Parent session deletion cascades queued job & temporary transcript
    const s3 = fixture.createActiveSession(fixture.englishPath.id, "English");
    fixture.jobs.finalizeSessionAndEnqueue(s3.id, {
      status: "completed",
      transcript: SAMPLE_TRANSCRIPT,
    });
    assert.notEqual(getRawTranscriptPayload(fixture.db, s3.id), null);
    assert.equal(fixture.sessions.delete(s3.id), true);
    assert.equal(fixture.jobs.findBySessionId(s3.id), null);
  } finally {
    closeDatabase(fixture.db);
  }
});
