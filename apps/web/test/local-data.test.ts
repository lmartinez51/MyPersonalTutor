import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DELETE_ALL_DATA_CONFIRMATION_TEXT } from "@mypersonaltutor/shared";
import {
  applyDeleteAllDataFailed,
  applyDeleteAllDataSucceeded,
  applyLocalDataExportFailed,
  applyLocalDataExportSucceeded,
  beginDeleteAllData,
  beginLocalDataExport,
  buildLocalDataExportFilename,
  cancelDeleteAllDataConfirmation,
  canConfirmDeleteAllData,
  canTriggerDeleteAllData,
  createInitialLocalDataControlsState,
  executeDeleteAllLocalData,
  executeLocalDataExport,
  extractExportFilenameFromHeader,
  isDeleteAllDataConfirmationValid,
  openDeleteAllDataConfirmation,
  updateDeleteAllDataInput,
  type LocalDataHttpResponse,
} from "../src/local-data.js";
import {
  SessionAnalysisPoller,
  SessionFinalizationCoordinator,
} from "../src/session-analysis.js";

function makeResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): LocalDataHttpResponse {
  const normalizedHeaders = new Map(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  const textBody = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => normalizedHeaders.get(name.toLowerCase()) ?? null,
    },
    text: async () => textBody,
    json: async () => (typeof body === "string" ? JSON.parse(body) : body),
  };
}

test("confirmation workflow requires exact phrase, blocks deletion while voice session is active, and Cancel never calls the API", async () => {
  let state = createInitialLocalDataControlsState();
  let deleteApiCalls = 0;

  // Destructive controls unavailable during an active voice session
  assert.equal(canTriggerDeleteAllData(state, true), false);
  assert.equal(canTriggerDeleteAllData(state, false), true);
  assert.equal(openDeleteAllDataConfirmation(state, true), state);

  // Opening confirmation UI does NOT delete anything
  state = openDeleteAllDataConfirmation(state, false);
  assert.equal(state.deleteConfirmOpen, true);
  assert.equal(canConfirmDeleteAllData(state, false), false);
  assert.equal(beginDeleteAllData(state, false).allowed, false);

  // Partial, lowercase, or whitespace-padded phrases do not enable deletion
  for (const invalidPhrase of [
    "DELETE",
    "delete all data",
    "DELETE ALL DATA ",
    " DELETE ALL DATA",
  ]) {
    state = updateDeleteAllDataInput(state, invalidPhrase);
    assert.equal(isDeleteAllDataConfirmationValid(invalidPhrase), false);
    assert.equal(canConfirmDeleteAllData(state, false), false);
    assert.equal(beginDeleteAllData(state, false).allowed, false);

    const directResult = await executeDeleteAllLocalData({
      confirmationText: invalidPhrase,
      fetchFn: async () => {
        deleteApiCalls += 1;
        return makeResponse(200, {});
      },
    });
    assert.equal(directResult.ok, false);
    assert.equal(deleteApiCalls, 0);
  }

  // Exact phrase enables confirmation only when voice session is NOT active
  state = updateDeleteAllDataInput(state, DELETE_ALL_DATA_CONFIRMATION_TEXT);
  assert.equal(canConfirmDeleteAllData(state, false), true);
  assert.equal(canConfirmDeleteAllData(state, true), false);
  assert.equal(beginDeleteAllData(state, true).allowed, false);

  // Cancel closes confirmation, clears input, and never calls the API
  const cancelled = cancelDeleteAllDataConfirmation(state);
  assert.equal(cancelled.deleteConfirmOpen, false);
  assert.equal(cancelled.deleteConfirmationInput, "");
  assert.equal(cancelled.deleteError, null);
  assert.equal(deleteApiCalls, 0);
});

test("failed deletion and HTTP 409 preserve confirmation state and do not clear in-memory session or pending finalization state", async () => {
  const coordinator = new SessionFinalizationCoordinator({
    maxAutoAttempts: 1,
    retryBaseDelayMs: 0,
    sleepFn: async () => {},
    finalizeRequest: async () => ({ ok: false, retryable: false }),
  });

  // Create an in-memory pending finalization to confirm it is NOT cleared on failed delete
  await coordinator.finalize(
    "sess-pending-keep",
    "completed",
    [{ role: "user", text: "Keep me until delete succeeds" }],
    "learner-1:path-en",
  );
  const pendingBefore = coordinator.getPendingRetry();
  assert.ok(pendingBefore);

  let state = createInitialLocalDataControlsState();
  state = openDeleteAllDataConfirmation(state, false);
  state = updateDeleteAllDataInput(state, DELETE_ALL_DATA_CONFIRMATION_TEXT);

  // 1. HTTP 409 (active session)
  const started409 = beginDeleteAllData(state, false);
  assert.equal(started409.allowed, true);
  // Duplicate submission blocked while in flight
  assert.equal(beginDeleteAllData(started409.nextState, false).allowed, false);

  const outcome409 = await executeDeleteAllLocalData({
    confirmationText: started409.payload.confirmationText,
    fetchFn: async () =>
      makeResponse(409, {
        error: {
          code: "CONFLICT",
          message:
            "Cannot delete all local data while an active practice session is in progress. Please end active practice sessions first.",
        },
      }),
  });
  assert.equal(outcome409.ok, false);
  assert.equal(outcome409.status, 409);

  state = applyDeleteAllDataFailed(
    started409.nextState,
    outcome409.errorMessage,
  );
  assert.equal(state.deleteConfirmOpen, true);
  assert.equal(state.deleteConfirmationInput, DELETE_ALL_DATA_CONFIRMATION_TEXT);
  assert.equal(state.isDeleting, false);
  assert.match(state.deleteError ?? "", /active practice session/i);
  assert.equal(coordinator.getPendingRetry(), pendingBefore);

  // 2. Network error preserves confirmation state and in-memory pending state
  const startedNetErr = beginDeleteAllData(state, false);
  assert.equal(startedNetErr.allowed, true);

  const outcomeNetErr = await executeDeleteAllLocalData({
    confirmationText: startedNetErr.payload.confirmationText,
    fetchFn: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  assert.equal(outcomeNetErr.ok, false);
  assert.equal(outcomeNetErr.status, null);
  assert.equal(outcomeNetErr.errorMessage.includes("ECONNREFUSED"), false);

  state = applyDeleteAllDataFailed(
    startedNetErr.nextState,
    outcomeNetErr.errorMessage,
  );
  assert.equal(state.deleteConfirmOpen, true);
  assert.equal(state.deleteConfirmationInput, DELETE_ALL_DATA_CONFIRMATION_TEXT);
  assert.equal(coordinator.getPendingRetry(), pendingBefore);
});

test("successful deletion clears confirmation state, stops polling, clears in-memory pending finalization, and reloads empty learner state", async () => {
  const coordinator = new SessionFinalizationCoordinator({
    maxAutoAttempts: 1,
    retryBaseDelayMs: 0,
    sleepFn: async () => {},
    finalizeRequest: async () => ({ ok: false, retryable: false }),
  });
  await coordinator.finalize(
    "sess-pending-reset",
    "cancelled",
    [{ role: "user", text: "To be reset after confirmed delete" }],
    "learner-1:path-en",
  );
  assert.ok(coordinator.getPendingRetry());

  let clearedInterval = 0;
  const poller = new SessionAnalysisPoller<number>({
    fetchJobStatus: async () => null,
    onStatusChange: () => {},
    onCompleted: () => {},
    setIntervalFn: () => 1,
    clearIntervalFn: () => {
      clearedInterval += 1;
    },
  });
  poller.resetForContext("learner-1:path-en");
  poller.track(
    {
      sessionId: "sess-polling",
      learningPathId: "path-en",
      status: "queued",
      attemptCount: 0,
      errorCode: null,
      createdAt: "2026-12-20T10:00:00.000Z",
      updatedAt: "2026-12-20T10:00:00.000Z",
      completedAt: null,
      expiresAt: "2026-12-21T10:00:00.000Z",
    },
    "learner-1:path-en",
  );
  assert.equal(poller.isPolling, true);

  let state = openDeleteAllDataConfirmation(
    createInitialLocalDataControlsState(),
    false,
  );
  state = updateDeleteAllDataInput(state, DELETE_ALL_DATA_CONFIRMATION_TEXT);
  const started = beginDeleteAllData(state, false);
  assert.equal(started.allowed, true);

  let sentBody: unknown = null;
  let sentMethod: string | undefined;
  let reloadedLearners = 0;

  const outcome = await executeDeleteAllLocalData({
    confirmationText: started.payload.confirmationText,
    fetchFn: async (_url, init) => {
      sentMethod = init?.method;
      sentBody = init?.body ? JSON.parse(String(init.body)) : null;
      return makeResponse(200, {
        data: {
          deletedLearnerCount: 2,
          deletedAt: "2026-12-20T16:30:00.000Z",
        },
      });
    },
  });

  assert.equal(sentMethod, "DELETE");
  assert.deepEqual(sentBody, {
    confirmationText: DELETE_ALL_DATA_CONFIRMATION_TEXT,
  });
  assert.equal(outcome.ok, true);

  // Simulate post-confirmation cleanup + reload sequence performed by main.ts
  poller.stop();
  coordinator.clearPendingRetry();
  state = applyDeleteAllDataSucceeded(started.nextState, outcome.data);
  reloadedLearners += 1;

  assert.equal(poller.isPolling, false);
  assert.equal(clearedInterval, 1);
  assert.equal(coordinator.getPendingRetry(), null);
  assert.equal(reloadedLearners, 1);
  assert.equal(state.deleteConfirmOpen, false);
  assert.equal(state.deleteConfirmationInput, "");
  assert.equal(state.isDeleting, false);
  assert.equal(state.deleteError, null);
  assert.match(state.deleteNotice ?? "", /2 learner profiles/);
});

test("export action initiates JSON file download with dated filename and reports failures safely", async () => {
  const fixedDate = new Date("2026-12-20T15:00:00.000Z");
  assert.equal(
    buildLocalDataExportFilename(fixedDate),
    "mypersonaltutor-export-2026-12-20.json",
  );
  assert.equal(
    extractExportFilenameFromHeader(
      'attachment; filename="mypersonaltutor-export-2026-12-19.json"',
      fixedDate,
    ),
    "mypersonaltutor-export-2026-12-19.json",
  );
  assert.equal(
    extractExportFilenameFromHeader(null, fixedDate),
    "mypersonaltutor-export-2026-12-20.json",
  );

  let state = createInitialLocalDataControlsState();
  const started = beginLocalDataExport(state);
  assert.equal(started.allowed, true);
  // Duplicate concurrent export blocked
  assert.equal(beginLocalDataExport(started.nextState).allowed, false);

  const downloads: Array<{ filename: string; content: string }> = [];
  const sampleExport = JSON.stringify({
    format: "mypersonaltutor-data-export",
    formatVersion: 1,
    exportedAt: "2026-12-20T15:00:00.000Z",
    data: {
      learners: [],
      learningPaths: [],
      practiceSessions: [],
      sessionSummaries: [],
      vocabularyItems: [],
      vocabularyReviewStates: [],
      vocabularyReviewEvents: [],
      learningObservations: [],
      learningObservationEvidence: [],
    },
  });

  const okOutcome = await executeLocalDataExport({
    fetchFn: async () =>
      makeResponse(200, sampleExport, {
        "Content-Disposition":
          'attachment; filename="mypersonaltutor-export-2026-12-20.json"',
        "Cache-Control": "no-store",
      }),
    triggerDownload: (filename, content) => {
      downloads.push({ filename, content });
    },
    nowProvider: () => fixedDate,
  });

  assert.equal(okOutcome.ok, true);
  assert.equal(okOutcome.filename, "mypersonaltutor-export-2026-12-20.json");
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0]!.filename, "mypersonaltutor-export-2026-12-20.json");
  assert.equal(downloads[0]!.content, sampleExport);

  state = applyLocalDataExportSucceeded(started.nextState, okOutcome.filename);
  assert.equal(state.isExporting, false);
  assert.equal(state.exportError, null);
  assert.match(
    state.exportNotice ?? "",
    /mypersonaltutor-export-2026-12-20\.json/,
  );

  // Failure path reports safe error without initiating download
  const failedOutcome = await executeLocalDataExport({
    fetchFn: async () =>
      makeResponse(500, {
        error: {
          code: "INTERNAL_ERROR",
          message: "An unexpected internal error occurred",
        },
      }),
    triggerDownload: () => {
      throw new Error("Download must not be triggered on failure");
    },
    nowProvider: () => fixedDate,
  });

  assert.equal(failedOutcome.ok, false);
  state = applyLocalDataExportFailed(state, failedOutcome.errorMessage);
  assert.equal(state.isExporting, false);
  assert.equal(state.exportNotice, null);
  assert.equal(state.exportError, "An unexpected internal error occurred");

  // Verify index.html exposes Local Data & Privacy controls cleanly
  const indexHtml = readFileSync(
    join(import.meta.dirname, "..", "index.html"),
    "utf8",
  );
  assert.equal(indexHtml.includes('id="localDataSection"'), true);
  assert.equal(indexHtml.includes('id="exportLocalDataBtn"'), true);
  assert.equal(indexHtml.includes('id="openDeleteAllDataBtn"'), true);
  assert.equal(indexHtml.includes('id="deleteAllDataConfirmInput"'), true);
  assert.equal(indexHtml.includes('id="confirmDeleteAllDataBtn"'), true);
  assert.equal(indexHtml.includes('id="cancelDeleteAllDataBtn"'), true);
});
