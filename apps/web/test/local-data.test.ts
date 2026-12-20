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
  canStartLocalDataExport,
  canStartVoiceSessionWithLocalData,
  canTriggerDeleteAllData,
  clearDeleteAllDataReloadError,
  createInitialLocalDataControlsState,
  DataResetEpoch,
  executeConfirmedDeleteAllDataFlow,
  executeDeleteAllLocalData,
  executeLocalDataExport,
  extractExportFilenameFromHeader,
  isDeleteAllDataConfirmationValid,
  openDeleteAllDataConfirmation,
  updateDeleteAllDataInput,
  type LocalDataHttpResponse,
} from "../src/local-data.js";
import {
  applyObservationsListLoaded,
  beginObservationsListLoad,
  createInitialObservationsState,
  resetObservationsForContext,
} from "../src/observations.js";
import {
  applyReviewQueueLoaded,
  createInitialReviewSessionState,
  resetReviewStateForContext,
} from "../src/reviews.js";
import {
  LateSessionFinalizationBuffer,
  PendingFinalizationStartGuard,
  SessionAnalysisPoller,
  SessionFinalizationCoordinator,
} from "../src/session-analysis.js";
import {
  applySessionSummaryLoaded,
  createInitialSessionSummaryState,
  openSessionSummaryEditor,
  resetSessionSummaryForContext,
} from "../src/session-summary.js";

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

test("export and deletion operations are mutually exclusive and block concurrent voice session starts", () => {
  // 1. While export is in progress, opening or confirming deletion is blocked
  let state = createInitialLocalDataControlsState();
  const exportStarted = beginLocalDataExport(state);
  assert.equal(exportStarted.allowed, true);
  state = exportStarted.nextState;

  assert.equal(canStartLocalDataExport(state), false);
  assert.equal(beginLocalDataExport(state).allowed, false);
  assert.equal(canTriggerDeleteAllData(state, false), false);
  assert.equal(openDeleteAllDataConfirmation(state, false), state);

  // Even if confirmation was already open before export began, confirming deletion is blocked while exporting
  let openThenExport = openDeleteAllDataConfirmation(
    createInitialLocalDataControlsState(),
    false,
  );
  openThenExport = updateDeleteAllDataInput(
    openThenExport,
    DELETE_ALL_DATA_CONFIRMATION_TEXT,
  );
  const startedExportWhileOpen = beginLocalDataExport(openThenExport);
  assert.equal(startedExportWhileOpen.allowed, true);
  assert.equal(
    canConfirmDeleteAllData(startedExportWhileOpen.nextState, false),
    false,
  );
  assert.equal(
    beginDeleteAllData(startedExportWhileOpen.nextState, false).allowed,
    false,
  );
  // Updating confirmation text while exporting is also ignored
  assert.equal(
    updateDeleteAllDataInput(startedExportWhileOpen.nextState, "changed"),
    startedExportWhileOpen.nextState,
  );

  // 2. While deletion is in progress, export and voice session starts are both blocked
  let deletingState = openDeleteAllDataConfirmation(
    createInitialLocalDataControlsState(),
    false,
  );
  deletingState = updateDeleteAllDataInput(
    deletingState,
    DELETE_ALL_DATA_CONFIRMATION_TEXT,
  );
  assert.equal(canStartVoiceSessionWithLocalData(deletingState), true);

  const deleteStarted = beginDeleteAllData(deletingState, false);
  assert.equal(deleteStarted.allowed, true);
  deletingState = deleteStarted.nextState;

  assert.equal(canStartLocalDataExport(deletingState), false);
  assert.equal(beginLocalDataExport(deletingState).allowed, false);
  assert.equal(canTriggerDeleteAllData(deletingState, false), false);
  assert.equal(canConfirmDeleteAllData(deletingState, false), false);
  assert.equal(beginDeleteAllData(deletingState, false).allowed, false);
  assert.equal(canStartVoiceSessionWithLocalData(deletingState), false);

  // Cancel is also blocked while deletion request is in flight
  assert.equal(cancelDeleteAllDataConfirmation(deletingState), deletingState);

  // 3. After failed deletion, voice start and export are re-enabled cleanly
  const afterFailure = applyDeleteAllDataFailed(
    deletingState,
    "Temporary server error",
  );
  assert.equal(canStartVoiceSessionWithLocalData(afterFailure), true);
  assert.equal(canStartLocalDataExport(afterFailure), true);
  assert.equal(canConfirmDeleteAllData(afterFailure, false), true);
});

test("failed deletion (409, 500, malformed JSON, network error) preserves confirmation state, learner state, and pending finalization", async () => {
  const coordinator = new SessionFinalizationCoordinator({
    maxAutoAttempts: 1,
    retryBaseDelayMs: 0,
    sleepFn: async () => {},
    finalizeRequest: async () => ({ ok: false, retryable: false }),
  });

  await coordinator.finalize(
    "sess-pending-keep",
    "completed",
    [{ role: "user", text: "Keep me until delete succeeds" }],
    "learner-1:path-en",
  );
  const pendingBefore = coordinator.getPendingRetry();
  assert.ok(pendingBefore);

  const startGuard = new PendingFinalizationStartGuard(coordinator);
  assert.equal(startGuard.requestStart().action, "confirm_discard");
  assert.equal(startGuard.isAwaitingConfirmation, true);

  let state = openDeleteAllDataConfirmation(
    createInitialLocalDataControlsState(),
    false,
  );
  state = updateDeleteAllDataInput(state, DELETE_ALL_DATA_CONFIRMATION_TEXT);
  let resetCalls = 0;
  let reloadCalls = 0;

  const failureCases: Array<{
    name: string;
    fetchFn: () => Promise<LocalDataHttpResponse>;
    expectedPattern: RegExp;
  }> = [
    {
      name: "HTTP 409 active session",
      fetchFn: async () =>
        makeResponse(409, {
          error: {
            code: "CONFLICT",
            message:
              "Cannot delete all local data while an active practice session is in progress. Please end active practice sessions first.",
          },
        }),
      expectedPattern: /active practice session/i,
    },
    {
      name: "HTTP 500 server error",
      fetchFn: async () =>
        makeResponse(500, {
          error: {
            code: "INTERNAL_ERROR",
            message: "An unexpected internal error occurred",
          },
        }),
      expectedPattern: /unexpected internal error/i,
    },
    {
      name: "Malformed 200 JSON payload",
      fetchFn: async () => makeResponse(200, { unexpected: true }),
      expectedPattern: /unexpected response/i,
    },
    {
      name: "Network error",
      fetchFn: async () => {
        throw new Error("ECONNREFUSED");
      },
      expectedPattern: /network error/i,
    },
  ];

  for (const testCase of failureCases) {
    const result = await executeConfirmedDeleteAllDataFlow({
      getState: () => state,
      setState: (next) => {
        state = next;
      },
      isVoiceBusy: () => false,
      executeDelete: (confirmationText) =>
        executeDeleteAllLocalData({
          confirmationText,
          fetchFn: testCase.fetchFn,
        }),
      resetAllLocalState: () => {
        resetCalls += 1;
      },
      reloadLearners: async () => {
        reloadCalls += 1;
        return { ok: true };
      },
    });

    assert.equal(result.started, true, testCase.name);
    assert.equal(result.deleted, false, testCase.name);
    assert.equal(result.reloadFailed, false, testCase.name);
    assert.equal(resetCalls, 0, testCase.name);
    assert.equal(reloadCalls, 0, testCase.name);
    assert.equal(state.deleteConfirmOpen, true, testCase.name);
    assert.equal(
      state.deleteConfirmationInput,
      DELETE_ALL_DATA_CONFIRMATION_TEXT,
      testCase.name,
    );
    assert.equal(state.isDeleting, false, testCase.name);
    assert.equal(state.deleteNotice, null, testCase.name);
    assert.match(state.deleteError ?? "", testCase.expectedPattern, testCase.name);
    // Pending finalization and discard prompt remain intact on failed deletion
    assert.equal(coordinator.getPendingRetry(), pendingBefore, testCase.name);
    assert.equal(startGuard.isAwaitingConfirmation, true, testCase.name);
  }
});

test("successful deletion performs complete in-memory reset, rejects pre-deletion async responses, and handles post-deletion reload failure truthfully", async () => {
  const epoch = new DataResetEpoch();
  const preDeleteEpoch = epoch.current;

  // Populate every in-memory slice as if a learner & path were active before deletion
  let cachedLearners = [{ id: "learner-1", displayName: "Mateo" }];
  let cachedVocab = [{ id: "vocab-1", term: "oat milk" }];
  let observationsState = createInitialObservationsState("learner-1:path-en");
  const obsLoadStarted = beginObservationsListLoad(
    observationsState,
    "learner-1:path-en",
  );
  observationsState = obsLoadStarted.nextState;

  let reflectionState = createInitialSessionSummaryState("learner-1:path-en");
  const reflectionOpened = openSessionSummaryEditor(
    reflectionState,
    {
      id: "sess-1",
      topic: "Cafe",
      targetLanguage: "English",
      status: "completed",
    },
    "learner-1:path-en",
  );
  assert.equal(reflectionOpened.allowed, true);
  reflectionState = reflectionOpened.nextState;

  let reviewState = applyReviewQueueLoaded(
    createInitialReviewSessionState("learner-1:path-en"),
    {
      items: [],
      dueCount: 3,
      asOf: "2026-12-20T16:00:00.000Z",
    },
    "learner-1:path-en",
  );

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
  const lateBuffer = new LateSessionFinalizationBuffer();
  lateBuffer.record("completed", [{ role: "user", text: "Late buffer" }]);
  const startGuard = new PendingFinalizationStartGuard(coordinator);
  assert.equal(startGuard.requestStart().action, "confirm_discard");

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

  let state = openDeleteAllDataConfirmation(
    createInitialLocalDataControlsState(),
    false,
  );
  state = updateDeleteAllDataInput(state, DELETE_ALL_DATA_CONFIRMATION_TEXT);

  const events: string[] = [];

  const result = await executeConfirmedDeleteAllDataFlow({
    getState: () => state,
    setState: (next) => {
      state = next;
    },
    isVoiceBusy: () => false,
    executeDelete: async (confirmationText) => {
      events.push("delete");
      return executeDeleteAllLocalData({
        confirmationText,
        fetchFn: async () =>
          makeResponse(200, {
            data: {
              deletedLearnerCount: 2,
              deletedAt: "2026-12-20T16:30:00.000Z",
            },
          }),
      });
    },
    resetAllLocalState: () => {
      events.push("reset");
      epoch.advance();
      cachedLearners = [];
      cachedVocab = [];
      observationsState = resetObservationsForContext(observationsState, null);
      reflectionState = resetSessionSummaryForContext(reflectionState, null);
      reviewState = resetReviewStateForContext(null);
      poller.resetForContext(null);
      lateBuffer.reset();
      startGuard.dismiss();
      coordinator.clearPendingRetry();
    },
    reloadLearners: async () => {
      events.push("reload");
      // Simulate GET /api/learners failing AFTER server-confirmed deletion
      return { ok: false, errorMessage: "API returned HTTP 503" };
    },
  });

  // Reset ran BEFORE reload attempt
  assert.deepEqual(events, ["delete", "reset", "reload"]);
  assert.equal(result.started, true);
  assert.equal(result.deleted, true);
  assert.equal(result.reloadFailed, true);

  // In-memory state remains completely reset despite reload failure
  assert.deepEqual(cachedLearners, []);
  assert.deepEqual(cachedVocab, []);
  assert.equal(observationsState.contextKey, null);
  assert.deepEqual(observationsState.items, []);
  assert.equal(reflectionState.isOpen, false);
  assert.equal(reflectionState.contextKey, null);
  assert.equal(reviewState.contextKey, null);
  assert.equal(reviewState.dueCount, null);
  assert.equal(poller.isPolling, false);
  assert.equal(clearedInterval, 1);
  assert.equal(lateBuffer.consume(), null);
  assert.equal(startGuard.isAwaitingConfirmation, false);
  assert.equal(coordinator.getPendingRetry(), null);

  // Local-data notice stays truthful (deletion succeeded) while reloadError surfaces recovery
  assert.equal(state.deleteConfirmOpen, false);
  assert.equal(state.deleteConfirmationInput, "");
  assert.equal(state.isDeleting, false);
  assert.equal(state.deleteError, null);
  assert.match(state.deleteNotice ?? "", /2 learner profiles/);
  assert.match(state.reloadError ?? "", /API returned HTTP 503/);

  // Pre-deletion asynchronous responses cannot repopulate state after reset
  assert.equal(epoch.isCurrent(preDeleteEpoch), false);
  const staleObsApplied = applyObservationsListLoaded(
    observationsState,
    [
      {
        id: "obs-stale",
        learningPathId: "path-en",
        kind: "recurring_error",
        title: "Stale observation",
        description: "Must be ignored",
        status: "active",
        evidenceCount: 1,
        createdAt: "2026-12-20T10:00:00.000Z",
        updatedAt: "2026-12-20T10:00:00.000Z",
      },
    ],
    obsLoadStarted.guard,
  );
  assert.equal(staleObsApplied, observationsState);
  assert.deepEqual(staleObsApplied.items, []);

  const staleReflectionApplied = applySessionSummaryLoaded(
    reflectionState,
    {
      sessionId: "sess-1",
      summary: "Stale reflection",
      strengths: "",
      corrections: "",
      nextSessionFocus: "",
      createdAt: "2026-12-20T10:00:00.000Z",
      updatedAt: "2026-12-20T10:00:00.000Z",
    },
    reflectionOpened.guard,
  );
  assert.equal(staleReflectionApplied, reflectionState);
  assert.equal(staleReflectionApplied.isOpen, false);

  // Retry refresh clears reloadError while keeping deleteNotice intact
  const recoveredState = clearDeleteAllDataReloadError(state);
  assert.equal(recoveredState.reloadError, null);
  assert.match(recoveredState.deleteNotice ?? "", /2 learner profiles/);
});

test("export action initiates JSON file download with dated filename, reports failures safely, and index.html exposes controls and disclosures", async () => {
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

  // Verify index.html exposes Local Data & Privacy controls, reload recovery, and external-processing disclosure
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
  assert.equal(indexHtml.includes('id="localDataDeleteReloadError"'), true);
  assert.equal(indexHtml.includes('id="retryReloadAfterDeleteBtn"'), true);
  assert.equal(
    indexHtml.includes("cannot recall an analysis request"),
    true,
  );

  // Verify successful deletion helper still works directly
  const directSuccess = applyDeleteAllDataSucceeded(
    createInitialLocalDataControlsState(),
    { deletedLearnerCount: 0, deletedAt: "2026-12-20T16:30:00.000Z" },
  );
  assert.match(directSuccess.deleteNotice ?? "", /no saved learner profiles/i);
});
