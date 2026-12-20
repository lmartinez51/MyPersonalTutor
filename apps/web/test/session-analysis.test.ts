import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type {
  FinalizePracticeSessionRequest,
  FinalizePracticeSessionResponse,
  SessionLearningAnalysisJob,
} from "@mypersonaltutor/shared";
import {
  ANALYSIS_MAX_POLL_ATTEMPTS,
  ANALYSIS_POLL_INTERVAL_MS,
  ANALYSIS_POLL_TIMEOUT_MESSAGE,
  FINALIZE_FAILED_MESSAGE,
  FINALIZE_MAX_AUTO_ATTEMPTS,
  LateSessionFinalizationBuffer,
  SessionAnalysisPoller,
  SessionFinalizationCoordinator,
  SessionTranscriptCapture,
  buildSessionAnalysisStatusUrl,
  buildSessionFinalizeUrl,
  formatSessionAnalysisStatusMessage,
  isRetryableFinalizationHttpStatus,
  type SessionAnalysisDisplayStatus,
} from "../src/session-analysis.js";
import { extractTranscriptMessages } from "../src/transcript.js";

function makeJob(
  overrides: Partial<SessionLearningAnalysisJob> = {},
): SessionLearningAnalysisJob {
  return {
    sessionId: overrides.sessionId ?? "sess-1",
    learningPathId: overrides.learningPathId ?? "path-en",
    status: overrides.status ?? "queued",
    attemptCount: overrides.attemptCount ?? 0,
    errorCode: overrides.errorCode ?? null,
    createdAt: overrides.createdAt ?? "2026-12-18T10:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-18T10:00:00.000Z",
    completedAt: overrides.completedAt ?? null,
    expiresAt: overrides.expiresAt ?? "2026-12-19T10:00:00.000Z",
  };
}

function makeFinalizeResponse(
  sessionId: string,
  status: "completed" | "cancelled",
  jobOverrides: Partial<SessionLearningAnalysisJob> = {},
): FinalizePracticeSessionResponse {
  return {
    session: {
      id: sessionId,
      learnerId: "learner-1",
      learningPathId: "path-en",
      topic: "Cafe",
      status,
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
      summaryNotes: null,
      endReason:
        status === "completed" ? "normal_completion" : "unexpected_disconnect",
      startedAt: "2026-12-18T10:00:00.000Z",
      endedAt: "2026-12-18T10:05:00.000Z",
      lastActivityAt: "2026-12-18T10:05:00.000Z",
      createdAt: "2026-12-18T10:00:00.000Z",
      updatedAt: "2026-12-18T10:05:00.000Z",
    },
    analysis: makeJob({ sessionId, status: "queued", ...jobOverrides }),
  };
}

test("extractTranscriptMessages and SessionTranscriptCapture preserve exact chronological turn order and reset cleanly", () => {
  const extracted = extractTranscriptMessages([
    {
      type: "message",
      role: "assistant",
      itemId: "a1",
      content: [{ type: "output_audio", transcript: "Hello! How are you?" }],
    },
    {
      type: "message",
      role: "user",
      itemId: "u1",
      content: [{ type: "input_audio", transcript: "I am fine, thanks!" }],
    },
    {
      type: "message",
      role: "user",
      itemId: "u2",
      content: [{ type: "input_audio", transcript: "Yesterday I go to park." }],
    },
    {
      type: "message",
      role: "assistant",
      itemId: "a2",
      content: [
        {
          type: "output_audio",
          transcript: "Nice! Remember 'I went to the park'.",
        },
      ],
    },
  ]);

  assert.deepEqual(
    extracted.orderedMessages.map((m) => ({ role: m.role, text: m.text })),
    [
      { role: "assistant", text: "Hello! How are you?" },
      { role: "user", text: "I am fine, thanks!" },
      { role: "user", text: "Yesterday I go to park." },
      { role: "assistant", text: "Nice! Remember 'I went to the park'." },
    ],
  );

  const capture = new SessionTranscriptCapture();
  capture.update(
    extracted.userMessages,
    extracted.tutorMessages,
    extracted.orderedMessages,
  );
  const snap = capture.snapshot();
  assert.deepEqual(snap, [
    { role: "assistant", text: "Hello! How are you?" },
    { role: "user", text: "I am fine, thanks!" },
    { role: "user", text: "Yesterday I go to park." },
    { role: "assistant", text: "Nice! Remember 'I went to the park'." },
  ]);
  assert.equal(Object.isFrozen(snap), true);

  // Reset clears captured transcript for next session while earlier snapshot stays immutable
  capture.reset();
  assert.deepEqual(capture.snapshot(), []);
  assert.equal(snap.length, 4);
});

test("SessionFinalizationCoordinator finalizes Stop (completed) and disconnect (cancelled) once per session on first attempt", async () => {
  assert.equal(buildSessionFinalizeUrl("s-1"), "/api/sessions/s-1/finalize");
  assert.equal(
    buildSessionAnalysisStatusUrl("s-1"),
    "/api/sessions/s-1/analysis",
  );
  assert.equal(isRetryableFinalizationHttpStatus(408), true);
  assert.equal(isRetryableFinalizationHttpStatus(429), true);
  assert.equal(isRetryableFinalizationHttpStatus(500), true);
  assert.equal(isRetryableFinalizationHttpStatus(503), true);
  assert.equal(isRetryableFinalizationHttpStatus(400), false);
  assert.equal(isRetryableFinalizationHttpStatus(404), false);
  assert.equal(isRetryableFinalizationHttpStatus(409), false);

  const calls: Array<{
    sessionId: string;
    payload: FinalizePracticeSessionRequest;
  }> = [];

  const coordinator = new SessionFinalizationCoordinator({
    sleepFn: async () => {},
    finalizeRequest: async (sessionId, payload) => {
      calls.push({ sessionId, payload });
      return {
        ok: true,
        data: makeFinalizeResponse(sessionId, payload.status),
      };
    },
  });

  const first = await coordinator.finalize(
    "sess-stop",
    "completed",
    [{ role: "user", text: "Good morning" }],
    "learner-1:path-en",
  );
  assert.equal(first.outcome, "succeeded");
  assert.equal(first.attempts, 1);
  assert.equal(coordinator.hasFinalized("sess-stop"), true);
  assert.equal(coordinator.isInFlight("sess-stop"), false);
  assert.equal(coordinator.getPendingRetry(), null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.payload.status, "completed");

  // Duplicate call after confirmed finalization is ignored
  const dup = await coordinator.finalize("sess-stop", "cancelled", []);
  assert.deepEqual(dup, { outcome: "ignored" });
  assert.equal(calls.length, 1);

  // Separate session cancelled on unexpected disconnect sends cancelled + transcript
  const second = await coordinator.finalize(
    "sess-drop",
    "cancelled",
    [{ role: "user", text: "Before drop" }],
    "learner-1:path-en",
  );
  assert.equal(second.outcome, "succeeded");
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.payload.status, "cancelled");
});

test("SessionFinalizationCoordinator retries transient failures with short exponential delays and succeeds on retry", async () => {
  const recordedDelays: number[] = [];
  const calls: FinalizePracticeSessionRequest[] = [];
  let attempt = 0;

  const coordinator = new SessionFinalizationCoordinator({
    retryBaseDelayMs: 500,
    sleepFn: async (ms) => {
      recordedDelays.push(ms);
    },
    finalizeRequest: async (sessionId, payload) => {
      attempt += 1;
      calls.push(payload);
      if (attempt === 1) {
        throw new Error("Transient network error");
      }
      if (attempt === 2) {
        return { ok: false, retryable: true };
      }
      return {
        ok: true,
        data: makeFinalizeResponse(sessionId, payload.status),
      };
    },
  });

  const mutableTranscript = [
    { role: "user" as const, text: "I went to the market." },
  ];
  const result = await coordinator.finalize(
    "sess-retry-ok",
    "cancelled",
    mutableTranscript,
    "learner-1:path-en",
  );

  assert.equal(result.outcome, "succeeded");
  assert.equal(result.attempts, 3);
  assert.deepEqual(recordedDelays, [500, 1000]);
  assert.equal(coordinator.hasFinalized("sess-retry-ok"), true);
  assert.equal(coordinator.getPendingRetry(), null);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(calls[1], calls[2]);
  assert.equal(calls[2]!.status, "cancelled");
});

test("SessionFinalizationCoordinator never permanently blocks a session after all automatic attempts fail and supports explicit retry", async () => {
  const recordedDelays: number[] = [];
  const receivedPayloads: FinalizePracticeSessionRequest[] = [];
  let serverHealthy = false;

  const coordinator = new SessionFinalizationCoordinator({
    maxAutoAttempts: FINALIZE_MAX_AUTO_ATTEMPTS,
    retryBaseDelayMs: 250,
    sleepFn: async (ms) => {
      recordedDelays.push(ms);
    },
    finalizeRequest: async (sessionId, payload) => {
      receivedPayloads.push(payload);
      if (!serverHealthy) {
        return { ok: false, retryable: true };
      }
      return {
        ok: true,
        data: makeFinalizeResponse(sessionId, payload.status),
      };
    },
  });

  const sourceTranscript = [
    { role: "assistant" as const, text: "How was your weekend?" },
    { role: "user" as const, text: "It was very relaxing." },
  ];

  const firstRun = await coordinator.finalize(
    "sess-fail-then-retry",
    "cancelled",
    sourceTranscript,
    "learner-1:path-en",
  );

  // Mutate caller's original array after finalize to verify snapshot immutability
  sourceTranscript.push({ role: "user", text: "Mutated later" });

  assert.equal(firstRun.outcome, "failed");
  assert.equal(firstRun.attempts, 3);
  assert.equal(firstRun.retryable, true);
  assert.equal(firstRun.message, FINALIZE_FAILED_MESSAGE);
  assert.deepEqual(recordedDelays, [250, 500]);

  // Session MUST NOT be marked finalized or stuck in-flight
  assert.equal(coordinator.hasFinalized("sess-fail-then-retry"), false);
  assert.equal(coordinator.isInFlight("sess-fail-then-retry"), false);

  const pending = coordinator.getPendingRetry();
  assert.ok(pending);
  assert.equal(pending.sessionId, "sess-fail-then-retry");
  assert.equal(pending.status, "cancelled");
  assert.equal(pending.contextKey, "learner-1:path-en");
  assert.equal(pending.transcript.length, 2);
  assert.equal(Object.isFrozen(pending.transcript), true);

  // Manual retry succeeds and preserves exact original terminal status & transcript
  serverHealthy = true;
  const retryResult = await coordinator.retryPending();
  assert.equal(retryResult.outcome, "succeeded");
  assert.equal(retryResult.attempts, 1);
  assert.equal(coordinator.hasFinalized("sess-fail-then-retry"), true);
  assert.equal(coordinator.getPendingRetry(), null);
  assert.equal(receivedPayloads.length, 4);
  assert.equal(receivedPayloads[3]!.status, "cancelled");
  assert.deepEqual(receivedPayloads[3]!.transcript, [
    { role: "assistant", text: "How was your weekend?" },
    { role: "user", text: "It was very relaxing." },
  ]);

  // Further retryPending calls when empty are ignored
  assert.deepEqual(await coordinator.retryPending(), { outcome: "ignored" });

  // Non-retryable 4xx stops immediately on attempt 1 and does not permanently block
  let nonRetryCalls = 0;
  const nonRetryCoordinator = new SessionFinalizationCoordinator({
    sleepFn: async () => {
      throw new Error("Should not sleep for non-retryable failure");
    },
    finalizeRequest: async () => {
      nonRetryCalls += 1;
      return { ok: false, retryable: false };
    },
  });
  const nonRetryRes = await nonRetryCoordinator.finalize(
    "sess-409",
    "completed",
    [],
  );
  assert.equal(nonRetryRes.outcome, "failed");
  assert.equal(nonRetryRes.attempts, 1);
  assert.equal(nonRetryRes.retryable, false);
  assert.equal(nonRetryCalls, 1);
  assert.equal(nonRetryCoordinator.hasFinalized("sess-409"), false);
  nonRetryCoordinator.clearPendingRetry();
  assert.equal(nonRetryCoordinator.getPendingRetry(), null);
});

test("SessionFinalizationCoordinator blocks duplicate concurrent submissions while a request is in flight", async () => {
  let resolveFirstRequest!: (
    value: { ok: true; data: FinalizePracticeSessionResponse },
  ) => void;
  let requestCount = 0;

  const coordinator = new SessionFinalizationCoordinator({
    sleepFn: async () => {},
    finalizeRequest: (sessionId, payload) => {
      requestCount += 1;
      return new Promise((resolve) => {
        resolveFirstRequest = resolve;
        void sessionId;
        void payload;
      });
    },
  });

  const firstPromise = coordinator.finalize("sess-inflight", "completed", [
    { role: "user", text: "First call" },
  ]);

  assert.equal(coordinator.isInFlight("sess-inflight"), true);
  assert.equal(coordinator.hasFinalized("sess-inflight"), false);

  // Concurrent duplicate call is blocked without issuing a second request
  const concurrentResult = await coordinator.finalize(
    "sess-inflight",
    "cancelled",
    [],
  );
  assert.deepEqual(concurrentResult, { outcome: "ignored" });
  assert.equal(requestCount, 1);

  resolveFirstRequest({
    ok: true,
    data: makeFinalizeResponse("sess-inflight", "completed"),
  });
  const firstResult = await firstPromise;
  assert.equal(firstResult.outcome, "succeeded");
  assert.equal(coordinator.isInFlight("sess-inflight"), false);
  assert.equal(coordinator.hasFinalized("sess-inflight"), true);
});

test("SessionFinalizationCoordinator handles retry after an ambiguous network failure where server already committed", async () => {
  // Simulate backend committing on attempt 1, response lost on wire,
  // and attempt 2 receiving the existing idempotent server-side job.
  const committedJobs = new Map<string, FinalizePracticeSessionResponse>();
  let serverCalls = 0;

  const coordinator = new SessionFinalizationCoordinator({
    retryBaseDelayMs: 100,
    sleepFn: async () => {},
    finalizeRequest: async (sessionId, payload) => {
      serverCalls += 1;
      let existing = committedJobs.get(sessionId);
      if (!existing) {
        existing = makeFinalizeResponse(sessionId, payload.status, {
          status: "processing",
          createdAt: "2026-12-18T11:00:00.000Z",
        });
        committedJobs.set(sessionId, existing);
        // Response lost after server commit (ambiguous client failure)
        throw new Error("Connection reset after write");
      }
      return { ok: true, data: existing };
    },
  });

  const res = await coordinator.finalize("sess-ambiguous", "completed", [
    { role: "user", text: "Ambiguous commit test" },
  ]);

  assert.equal(res.outcome, "succeeded");
  assert.equal(res.attempts, 2);
  assert.equal(serverCalls, 2);
  assert.equal(committedJobs.size, 1);
  assert.equal(res.data.analysis.sessionId, "sess-ambiguous");
  assert.equal(res.data.analysis.createdAt, "2026-12-18T11:00:00.000Z");
  assert.equal(coordinator.hasFinalized("sess-ambiguous"), true);
});

test("LateSessionFinalizationBuffer preserves actual terminal status for both Stop and unexpected disconnect before session creation resolves", async () => {
  const buffer = new LateSessionFinalizationBuffer();
  const capturedCalls: Array<{
    sessionId: string;
    payload: FinalizePracticeSessionRequest;
  }> = [];

  const coordinator = new SessionFinalizationCoordinator({
    sleepFn: async () => {},
    finalizeRequest: async (sessionId, payload) => {
      capturedCalls.push({ sessionId, payload });
      return {
        ok: true,
        data: makeFinalizeResponse(sessionId, payload.status),
      };
    },
  });

  // Case 1: Unexpected disconnect happens before POST /api/sessions resolves
  const disconnectTranscript = [
    { role: "user" as const, text: "Hello before early drop" },
  ];
  buffer.record("cancelled", disconnectTranscript);
  // Mutating input afterward cannot affect buffered snapshot
  disconnectTranscript.push({ role: "user", text: "mutated" });
  // Subsequent Stop click before handoff cannot overwrite the original cancelled status
  buffer.record("completed", []);

  const consumedDisconnect = buffer.consume();
  assert.ok(consumedDisconnect);
  assert.equal(consumedDisconnect.status, "cancelled");
  assert.deepEqual(consumedDisconnect.transcript, [
    { role: "user", text: "Hello before early drop" },
  ]);
  assert.equal(buffer.peek(), null);

  const disconnectRes = await coordinator.finalize(
    "sess-late-drop",
    consumedDisconnect.status,
    consumedDisconnect.transcript,
  );
  assert.equal(disconnectRes.outcome, "succeeded");
  assert.equal(disconnectRes.data.session.status, "cancelled");
  assert.equal(disconnectRes.data.session.endReason, "unexpected_disconnect");
  assert.equal(capturedCalls[0]!.payload.status, "cancelled");
  assert.deepEqual(capturedCalls[0]!.payload.transcript, [
    { role: "user", text: "Hello before early drop" },
  ]);

  // Case 2: Learner presses Stop before POST /api/sessions resolves
  buffer.record("completed", [
    { role: "assistant", text: "Ready to begin?" },
    { role: "user", text: "Actually I need to stop now." },
  ]);
  const consumedStop = buffer.consume();
  assert.ok(consumedStop);
  assert.equal(consumedStop.status, "completed");

  const stopRes = await coordinator.finalize(
    "sess-late-stop",
    consumedStop.status,
    consumedStop.transcript,
  );
  assert.equal(stopRes.outcome, "succeeded");
  assert.equal(stopRes.data.session.status, "completed");
  assert.equal(stopRes.data.session.endReason, "normal_completion");
  assert.equal(capturedCalls[1]!.payload.status, "completed");

  // Reset clears any unconsumed state
  buffer.record("cancelled", []);
  buffer.reset();
  assert.equal(buffer.peek(), null);
});

test("SessionAnalysisPoller polls until terminal status, handles polling-limit exhaustion with truthful notice, and ignores stale context responses", async () => {
  // Default polling window comfortably covers backend worker's ~185s worst-case retry window (5 minutes = 300s)
  assert.ok(
    ANALYSIS_MAX_POLL_ATTEMPTS * ANALYSIS_POLL_INTERVAL_MS >= 300_000,
    "Default polling window must cover at least 5 minutes",
  );

  // Status formatting never leaks raw provider errors
  assert.equal(
    formatSessionAnalysisStatusMessage("queued"),
    "Preparing learning observations…",
  );
  assert.equal(
    formatSessionAnalysisStatusMessage("processing"),
    "Preparing learning observations…",
  );
  assert.equal(
    formatSessionAnalysisStatusMessage("completed"),
    "Learning observations updated.",
  );
  assert.equal(
    formatSessionAnalysisStatusMessage("failed"),
    "Learning analysis could not be completed.",
  );
  assert.equal(formatSessionAnalysisStatusMessage("skipped"), null);

  let scheduledTick: (() => void) | null = null;
  let clearedCount = 0;
  const statusHistory: Array<{
    message: string | null;
    status: SessionAnalysisDisplayStatus | null;
  }> = [];
  const completedContexts: string[] = [];
  const pollResponses: SessionLearningAnalysisJob[] = [
    makeJob({ sessionId: "sess-1", status: "processing" }),
    makeJob({
      sessionId: "sess-1",
      status: "completed",
      completedAt: "2026-12-18T10:01:00.000Z",
    }),
  ];

  const poller = new SessionAnalysisPoller<number>({
    fetchJobStatus: async () => pollResponses.shift() ?? null,
    onStatusChange: (message, status) => {
      statusHistory.push({ message, status });
    },
    onCompleted: (ctx) => {
      completedContexts.push(ctx);
    },
    setIntervalFn: (cb) => {
      scheduledTick = cb;
      return 1;
    },
    clearIntervalFn: () => {
      clearedCount += 1;
      scheduledTick = null;
    },
  });

  poller.resetForContext("learner-1:path-en");
  poller.track(
    makeJob({ sessionId: "sess-1", status: "queued" }),
    "learner-1:path-en",
  );
  assert.equal(poller.isPolling, true);
  assert.equal(statusHistory.at(-1)?.message, "Preparing learning observations…");

  // First poll -> processing (keeps polling)
  assert.ok(scheduledTick);
  (scheduledTick as () => void)();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(poller.isPolling, true);
  assert.equal(completedContexts.length, 0);

  // Second poll -> completed (stops polling & triggers refresh)
  (scheduledTick as () => void)();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(poller.isPolling, false);
  assert.equal(clearedCount, 1);
  assert.equal(statusHistory.at(-1)?.message, "Learning observations updated.");
  assert.equal(statusHistory.at(-1)?.status, "completed");
  assert.deepEqual(completedContexts, ["learner-1:path-en"]);

  // Terminal failed job stops immediately without scheduling an interval
  poller.track(
    makeJob({
      sessionId: "sess-2",
      status: "failed",
      errorCode: "UPSTREAM_AUTH_ERROR",
    }),
    "learner-1:path-en",
  );
  assert.equal(poller.isPolling, false);
  assert.equal(
    statusHistory.at(-1)?.message,
    "Learning analysis could not be completed.",
  );

  // Polling-limit exhaustion while still queued/processing replaces "Preparing…" with truthful notice
  let timeoutTick: (() => void) | null = null;
  let timeoutCleared = 0;
  const timeoutStatuses: Array<{
    message: string | null;
    status: SessionAnalysisDisplayStatus | null;
  }> = [];
  const timeoutCompleted: string[] = [];

  const timeoutPoller = new SessionAnalysisPoller<number>({
    maxPolls: 2,
    fetchJobStatus: async () =>
      makeJob({ sessionId: "sess-slow", status: "processing" }),
    onStatusChange: (message, status) => {
      timeoutStatuses.push({ message, status });
    },
    onCompleted: (ctx) => {
      timeoutCompleted.push(ctx);
    },
    setIntervalFn: (cb) => {
      timeoutTick = cb;
      return 3;
    },
    clearIntervalFn: () => {
      timeoutCleared += 1;
      timeoutTick = null;
    },
  });

  timeoutPoller.resetForContext("learner-1:path-en");
  timeoutPoller.track(
    makeJob({ sessionId: "sess-slow", status: "queued" }),
    "learner-1:path-en",
  );
  assert.equal(timeoutPoller.isPolling, true);
  assert.equal(
    timeoutStatuses.at(-1)?.message,
    "Preparing learning observations…",
  );

  // Poll 1 -> still processing
  (timeoutTick as () => void)();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(timeoutPoller.isPolling, true);

  // Poll 2 (reaches maxPolls = 2) -> stops polling and updates UI to background-processing notice
  (timeoutTick as () => void)();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(timeoutPoller.isPolling, false);
  assert.equal(timeoutCleared, 1);
  assert.equal(timeoutCompleted.length, 0);
  assert.equal(timeoutStatuses.at(-1)?.status, "timed_out");
  assert.equal(timeoutStatuses.at(-1)?.message, ANALYSIS_POLL_TIMEOUT_MESSAGE);
  assert.equal(
    timeoutStatuses.at(-1)?.message?.includes("Preparing learning observations"),
    false,
  );

  // Exhaustion after transient fetch error on final poll also stops cleanly with timeout notice
  let errTick: (() => void) | null = null;
  const errStatuses: Array<{
    message: string | null;
    status: SessionAnalysisDisplayStatus | null;
  }> = [];
  const errPoller = new SessionAnalysisPoller<number>({
    maxPolls: 1,
    fetchJobStatus: async () => {
      throw new Error("Temporary network hiccup");
    },
    onStatusChange: (message, status) => {
      errStatuses.push({ message, status });
    },
    onCompleted: () => {},
    setIntervalFn: (cb) => {
      errTick = cb;
      return 4;
    },
    clearIntervalFn: () => {
      errTick = null;
    },
  });
  errPoller.resetForContext("learner-1:path-en");
  errPoller.track(
    makeJob({ sessionId: "sess-err", status: "queued" }),
    "learner-1:path-en",
  );
  (errTick as () => void)();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(errPoller.isPolling, false);
  assert.equal(errStatuses.at(-1)?.status, "timed_out");
  assert.equal(errStatuses.at(-1)?.message, ANALYSIS_POLL_TIMEOUT_MESSAGE);

  // Stale in-flight response across context switch is ignored
  let resolveSlowPoll!: (job: SessionLearningAnalysisJob) => void;
  const contextPoller = new SessionAnalysisPoller<number>({
    fetchJobStatus: () =>
      new Promise<SessionLearningAnalysisJob>((resolve) => {
        resolveSlowPoll = resolve;
      }),
    onStatusChange: (message, status) => {
      statusHistory.push({ message, status });
    },
    onCompleted: (ctx) => {
      completedContexts.push(ctx);
    },
    setIntervalFn: (cb) => {
      scheduledTick = cb;
      return 2;
    },
    clearIntervalFn: () => {
      scheduledTick = null;
    },
  });

  contextPoller.resetForContext("learner-1:path-en");
  contextPoller.track(
    makeJob({ sessionId: "sess-en", status: "queued" }),
    "learner-1:path-en",
  );
  (scheduledTick as () => void)();

  // Learner switches to Portuguese before poll resolves
  contextPoller.resetForContext("learner-1:path-pt");
  assert.equal(contextPoller.isPolling, false);

  resolveSlowPoll(makeJob({ sessionId: "sess-en", status: "completed" }));
  await Promise.resolve();
  await Promise.resolve();

  // English completion did NOT refresh Portuguese context or leak English status
  assert.deepEqual(completedContexts, ["learner-1:path-en"]);
  assert.equal(statusHistory.at(-1)?.message, null);
});

test("session finalization retry state stays strictly in memory without browser storage and exposes retry button in index.html", () => {
  const sessionAnalysisSrc = readFileSync(
    join(import.meta.dirname, "..", "src", "session-analysis.ts"),
    "utf8",
  );
  assert.equal(
    /\b(localStorage|sessionStorage|indexedDB)\b/.test(sessionAnalysisSrc),
    false,
    "session-analysis.ts must not persist pending transcripts in browser storage",
  );

  const indexHtml = readFileSync(
    join(import.meta.dirname, "..", "index.html"),
    "utf8",
  );
  assert.equal(indexHtml.includes('id="retrySessionFinalizeBtn"'), true);
});
