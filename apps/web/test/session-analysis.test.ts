import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  FinalizePracticeSessionRequest,
  FinalizePracticeSessionResponse,
  SessionLearningAnalysisJob,
} from "@mypersonaltutor/shared";
import {
  SessionAnalysisPoller,
  SessionFinalizationCoordinator,
  SessionTranscriptCapture,
  buildSessionAnalysisStatusUrl,
  buildSessionFinalizeUrl,
  formatSessionAnalysisStatusMessage,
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
        { type: "output_audio", transcript: "Nice! Remember 'I went to the park'." },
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

  // Reset clears captured transcript for next session while earlier snapshot stays immutable
  capture.reset();
  assert.deepEqual(capture.snapshot(), []);
  assert.equal(snap.length, 4);
});

test("SessionFinalizationCoordinator finalizes Stop (completed) and disconnect (cancelled) once per session", async () => {
  assert.equal(buildSessionFinalizeUrl("s-1"), "/api/sessions/s-1/finalize");
  assert.equal(
    buildSessionAnalysisStatusUrl("s-1"),
    "/api/sessions/s-1/analysis",
  );

  const calls: Array<{
    sessionId: string;
    payload: FinalizePracticeSessionRequest;
  }> = [];

  const coordinator = new SessionFinalizationCoordinator({
    finalizeRequest: async (sessionId, payload) => {
      calls.push({ sessionId, payload });
      return {
        session: {
          id: sessionId,
          learnerId: "learner-1",
          learningPathId: "path-en",
          topic: "Cafe",
          status: payload.status,
          targetLanguage: "English",
          supportLanguage: "Spanish",
          cefrLevel: "B1",
          correctionMode: "important-mistakes-only",
          summaryNotes: null,
          endReason:
            payload.status === "completed"
              ? "normal_completion"
              : "unexpected_disconnect",
          startedAt: "2026-12-18T10:00:00.000Z",
          endedAt: "2026-12-18T10:05:00.000Z",
          lastActivityAt: "2026-12-18T10:05:00.000Z",
          createdAt: "2026-12-18T10:00:00.000Z",
          updatedAt: "2026-12-18T10:05:00.000Z",
        },
        analysis: makeJob({ sessionId, status: "queued" }),
      } satisfies FinalizePracticeSessionResponse;
    },
  });

  const first = await coordinator.finalize("sess-stop", "completed", [
    { role: "user", text: "Good morning" },
  ]);
  assert.ok(first);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.payload.status, "completed");

  // Duplicate call for same session is blocked
  const dup = await coordinator.finalize("sess-stop", "cancelled", []);
  assert.equal(dup, null);
  assert.equal(calls.length, 1);

  // Separate session cancelled on unexpected disconnect sends cancelled + transcript
  const second = await coordinator.finalize("sess-drop", "cancelled", [
    { role: "user", text: "Before drop" },
  ]);
  assert.ok(second);
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.payload.status, "cancelled");
});

test("SessionAnalysisPoller polls until terminal status, refreshes observations on completed, stops on failed/skipped, and ignores stale context responses", async () => {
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
  const statusHistory: Array<string | null> = [];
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
    onStatusChange: (msg) => {
      statusHistory.push(msg);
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
  poller.track(makeJob({ sessionId: "sess-1", status: "queued" }), "learner-1:path-en");
  assert.equal(poller.isPolling, true);
  assert.equal(statusHistory.at(-1), "Preparing learning observations…");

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
  assert.equal(statusHistory.at(-1), "Learning observations updated.");
  assert.deepEqual(completedContexts, ["learner-1:path-en"]);

  // Terminal failed job stops immediately without scheduling an interval
  poller.track(
    makeJob({ sessionId: "sess-2", status: "failed", errorCode: "UPSTREAM_AUTH_ERROR" }),
    "learner-1:path-en",
  );
  assert.equal(poller.isPolling, false);
  assert.equal(
    statusHistory.at(-1),
    "Learning analysis could not be completed.",
  );

  // Stale in-flight response across context switch is ignored
  let resolveSlowPoll!: (job: SessionLearningAnalysisJob) => void;
  const contextPoller = new SessionAnalysisPoller<number>({
    fetchJobStatus: () =>
      new Promise<SessionLearningAnalysisJob>((resolve) => {
        resolveSlowPoll = resolve;
      }),
    onStatusChange: (msg) => {
      statusHistory.push(msg);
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
  assert.equal(statusHistory.at(-1), null);
});
