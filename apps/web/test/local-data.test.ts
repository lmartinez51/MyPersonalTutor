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
  canPerformLearnerDataMutation,
  canStartLocalDataExport,
  canStartVoiceSessionWithLocalData,
  canTriggerDeleteAllData,
  clearDeleteAllDataReloadError,
  clearDeleteBlockedByInFlightMutationsError,
  createInitialLocalDataControlsState,
  createLearnerDataMutationGuard,
  DataResetEpoch,
  DELETE_BLOCKED_BY_IN_FLIGHT_MUTATIONS_MESSAGE,
  executeConfirmedDeleteAllDataFlow,
  executeDeleteAllLocalData,
  executeLocalDataExport,
  extractExportFilenameFromHeader,
  isDeleteAllDataConfirmationValid,
  isLearnerDataMutationLocked,
  openDeleteAllDataConfirmation,
  updateDeleteAllDataInput,
  type LearnerDataMutationKind,
  type LocalDataHttpResponse,
} from "../src/local-data.js";
import {
  applyObservationsListLoaded,
  beginObservationSave,
  beginObservationsListLoad,
  createInitialObservationsState,
  openEditObservationForm,
  resetObservationsForContext,
} from "../src/observations.js";
import {
  applyReviewQueueLoaded,
  beginReviewSubmission,
  createInitialReviewSessionState,
  resetReviewStateForContext,
  revealReviewAnswer,
} from "../src/reviews.js";
import {
  LateSessionFinalizationBuffer,
  PendingFinalizationStartGuard,
  SessionAnalysisPoller,
  SessionFinalizationCoordinator,
} from "../src/session-analysis.js";
import {
  applySessionSummaryLoaded,
  beginSessionSummarySave,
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
      coordinator.reset();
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
  assert.equal(indexHtml.includes('id="localDataDeletePendingHint"'), true);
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

test("centralized deletion mutation lock blocks every learner-owned mutation while DELETE is in flight, restores on failure, and keeps lock active until post-deletion reset finishes", async () => {
  let state = openDeleteAllDataConfirmation(
    createInitialLocalDataControlsState(),
    false,
  );
  state = updateDeleteAllDataInput(state, DELETE_ALL_DATA_CONFIRMATION_TEXT);
  const mutationGuard = createLearnerDataMutationGuard(() => state);

  assert.equal(isLearnerDataMutationLocked(state), false);
  assert.equal(canPerformLearnerDataMutation(state, "learner_profile"), true);

  // Set up realistic active learner state across every feature slice
  let activeLearnerId: string | null = "learner-1";
  let activePathId: string | null = "path-en";
  const epoch = new DataResetEpoch();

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
  reflectionState = applySessionSummaryLoaded(
    reflectionOpened.nextState,
    null,
    reflectionOpened.guard,
  );

  let observationsState = createInitialObservationsState("learner-1:path-en");
  observationsState = openEditObservationForm(observationsState, {
    id: "obs-1",
    learningPathId: "path-en",
    kind: "recurring_error",
    title: "Past tense",
    description: "Mixed verb forms",
    status: "active",
    evidenceCount: 1,
    createdAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T10:00:00.000Z",
  });

  let reviewState = applyReviewQueueLoaded(
    {
      ...createInitialReviewSessionState(),
      contextKey: "learner-1:path-en",
      isOpen: true,
    },
    {
      dueCount: 1,
      asOf: "2026-12-20T16:00:00.000Z",
      items: [
        {
          item: {
            id: "vocab-1",
            learningPathId: "path-en",
            term: "oat milk",
            normalizedTerm: "oat milk",
            meaning: "leche de avena",
            partOfSpeech: "noun",
            exampleSentence: null,
            exampleTranslation: null,
            notes: null,
            sourceSessionId: null,
            status: "active",
            createdAt: "2026-12-20T10:00:00.000Z",
            updatedAt: "2026-12-20T10:00:00.000Z",
          },
          reviewState: {
            vocabularyItemId: "vocab-1",
            cardState: "new",
            easeFactor: 2.5,
            intervalDays: 0,
            repetitions: 0,
            lapses: 0,
            dueAt: "2026-12-20T10:00:00.000Z",
            lastReviewedAt: null,
            updatedAt: "2026-12-20T10:00:00.000Z",
          },
        },
      ],
    },
    "learner-1:path-en",
  );
  reviewState = revealReviewAnswer(reviewState);

  let finalizeRequestCount = 0;
  const coordinator = new SessionFinalizationCoordinator({
    maxAutoAttempts: 1,
    retryBaseDelayMs: 0,
    sleepFn: async () => {},
    finalizeRequest: async () => {
      finalizeRequestCount += 1;
      return { ok: false, retryable: false };
    },
  });
  await coordinator.finalize(
    "sess-pending-1",
    "cancelled",
    [{ role: "user", text: "Pending finalization before delete" }],
    "learner-1:path-en",
  );
  assert.equal(finalizeRequestCount, 1);
  const pendingBeforeDelete = coordinator.getPendingRetry();
  assert.ok(pendingBeforeDelete);

  const startGuard = new PendingFinalizationStartGuard(coordinator);
  assert.equal(startGuard.requestStart().action, "confirm_discard");

  // Track every outbound request attempted by guarded mutation handlers
  const issuedRequests: string[] = [];

  const attemptLearnerProfileMutation = () =>
    mutationGuard.runAsync("learner_profile", async () => {
      issuedRequests.push("POST /api/learners");
    });

  const attemptLearnerContextSwitch = (nextPathId: string) =>
    mutationGuard.run("learner_context", () => {
      activePathId = nextPathId;
      issuedRequests.push(`SWITCH ${nextPathId}`);
    });

  const attemptPathSettingsMutation = () =>
    mutationGuard.runAsync("learning_path_settings", async () => {
      issuedRequests.push("PATCH /api/learners/learner-1/paths/path-en");
    });

  const attemptVocabularyMutation = () =>
    mutationGuard.runAsync("vocabulary_mutation", async () => {
      issuedRequests.push("POST /api/learners/learner-1/paths/path-en/vocabulary");
    });

  const attemptReviewSubmission = () =>
    mutationGuard.runAsync("vocabulary_review", async () => {
      const transition = beginReviewSubmission(reviewState);
      if (transition.allowed) {
        reviewState = transition.nextState;
        issuedRequests.push(
          "POST /api/learners/learner-1/paths/path-en/vocabulary/vocab-1/reviews",
        );
      }
    });

  const attemptSessionSummarySave = () =>
    mutationGuard.runAsync("session_summary", async () => {
      const started = beginSessionSummarySave(reflectionState, {
        summary: "Practiced ordering coffee",
        strengths: "",
        corrections: "",
        nextSessionFocus: "",
      });
      if (started.allowed) {
        reflectionState = started.nextState;
        issuedRequests.push("PUT /api/sessions/sess-1/summary");
      }
    });

  const attemptObservationMutation = () =>
    mutationGuard.runAsync("observation_mutation", async () => {
      const started = beginObservationSave(observationsState, {
        title: "Updated title",
        description: "Updated description",
      });
      if (started.allowed) {
        observationsState = started.nextState;
        issuedRequests.push(
          "PATCH /api/learners/learner-1/paths/path-en/observations/obs-1",
        );
      }
    });

  const attemptFinalizationRetry = () =>
    mutationGuard.runAsync("session_finalization_retry", async () => {
      await coordinator.retryPending();
      issuedRequests.push("POST /api/sessions/sess-pending-1/finalize");
    });

  const attemptVoiceSessionStart = () =>
    mutationGuard.runAsync("voice_session_start", async () => {
      issuedRequests.push("POST /api/realtime/client-secret");
    });

  const attemptPendingDiscardAndStart = () =>
    mutationGuard.runAsync("pending_finalization_discard", async () => {
      startGuard.confirmDiscard();
      issuedRequests.push("DISCARD+POST /api/realtime/client-secret");
    });

  // 1. Start a deferred DELETE /api/data that will FAIL (409)
  let resolveFailedDelete!: (response: LocalDataHttpResponse) => void;
  const failedDeleteFlowPromise = executeConfirmedDeleteAllDataFlow({
    getState: () => state,
    setState: (next) => {
      state = next;
    },
    isVoiceBusy: () => false,
    executeDelete: (confirmationText) =>
      executeDeleteAllLocalData({
        confirmationText,
        fetchFn: () =>
          new Promise<LocalDataHttpResponse>((resolve) => {
            resolveFailedDelete = resolve;
          }),
      }),
    resetAllLocalState: () => {
      throw new Error("Reset must not run on failed deletion");
    },
    reloadLearners: async () => ({ ok: true }),
  });

  // While DELETE is in flight, the centralized lock MUST be active and block ALL mutations
  assert.equal(state.isDeleting, true);
  assert.equal(mutationGuard.isLocked(), true);
  assert.equal(isLearnerDataMutationLocked(state), true);

  assert.equal((await attemptLearnerProfileMutation()).executed, false);
  assert.equal(attemptLearnerContextSwitch("path-pt").executed, false);
  assert.equal((await attemptPathSettingsMutation()).executed, false);
  assert.equal((await attemptVocabularyMutation()).executed, false);
  assert.equal((await attemptReviewSubmission()).executed, false);
  assert.equal((await attemptSessionSummarySave()).executed, false);
  assert.equal((await attemptObservationMutation()).executed, false);
  assert.equal((await attemptFinalizationRetry()).executed, false);
  assert.equal((await attemptVoiceSessionStart()).executed, false);
  assert.equal((await attemptPendingDiscardAndStart()).executed, false);

  assert.deepEqual(issuedRequests, []);
  assert.equal(finalizeRequestCount, 1);
  assert.equal(activePathId, "path-en");
  assert.equal(reviewState.isSubmitting, false);
  assert.equal(reflectionState.isSaving, false);
  assert.equal(observationsState.isSavingObservation, false);
  assert.equal(coordinator.getPendingRetry(), pendingBeforeDelete);
  assert.equal(startGuard.isAwaitingConfirmation, true);

  // 2. Resolve DELETE with HTTP 409 failure -> releases lock without clearing any existing state
  resolveFailedDelete(
    makeResponse(409, {
      error: {
        code: "CONFLICT",
        message: "Cannot delete all local data while an active practice session is in progress.",
      },
    }),
  );
  const failedFlowResult = await failedDeleteFlowPromise;
  assert.equal(failedFlowResult.deleted, false);
  assert.equal(state.isDeleting, false);
  assert.equal(mutationGuard.isLocked(), false);
  assert.equal(state.deleteConfirmOpen, true);
  assert.equal(state.deleteConfirmationInput, DELETE_ALL_DATA_CONFIRMATION_TEXT);
  assert.equal(activeLearnerId, "learner-1");
  assert.equal(coordinator.getPendingRetry(), pendingBeforeDelete);
  assert.equal(startGuard.isAwaitingConfirmation, true);

  // After failure releases the lock, normal mutations are allowed again
  assert.equal((await attemptLearnerProfileMutation()).executed, true);
  assert.deepEqual(issuedRequests, ["POST /api/learners"]);
  issuedRequests.length = 0;

  // 3. Start a second deferred DELETE /api/data that SUCCEEDS
  let resolveSucceededDelete!: (response: LocalDataHttpResponse) => void;
  let mutationBlockedInsideReset = false;
  let stateClearedBeforeUnlock = false;

  const succeededDeleteFlowPromise = executeConfirmedDeleteAllDataFlow({
    getState: () => state,
    setState: (next) => {
      // Verify that when isDeleting transitions back to false, reset has already cleared all state
      if (state.isDeleting && !next.isDeleting && next.deleteNotice !== null) {
        stateClearedBeforeUnlock =
          activeLearnerId === null &&
          activePathId === null &&
          coordinator.getPendingRetry() === null &&
          !startGuard.isAwaitingConfirmation &&
          !reflectionState.isOpen &&
          !observationsState.editorOpen &&
          reviewState.contextKey === null;
      }
      state = next;
    },
    isVoiceBusy: () => false,
    executeDelete: (confirmationText) =>
      executeDeleteAllLocalData({
        confirmationText,
        fetchFn: () =>
          new Promise<LocalDataHttpResponse>((resolve) => {
            resolveSucceededDelete = resolve;
          }),
      }),
    resetAllLocalState: () => {
      // Lock MUST remain active throughout reset so no mutation can interleave mid-reset
      assert.equal(mutationGuard.isLocked(), true);
      mutationBlockedInsideReset =
        attemptLearnerContextSwitch("path-pt").executed === false;

      epoch.advance();
      activeLearnerId = null;
      activePathId = null;
      reflectionState = resetSessionSummaryForContext(reflectionState, null);
      observationsState = resetObservationsForContext(observationsState, null);
      reviewState = resetReviewStateForContext(null);
      startGuard.dismiss();
      coordinator.reset();
    },
    reloadLearners: async () => ({ ok: true }),
  });

  assert.equal(mutationGuard.isLocked(), true);
  assert.equal((await attemptVocabularyMutation()).executed, false);
  assert.deepEqual(issuedRequests, []);

  resolveSucceededDelete(
    makeResponse(200, {
      data: {
        deletedLearnerCount: 1,
        deletedAt: "2026-12-20T18:00:00.000Z",
      },
    }),
  );
  const succeededFlowResult = await succeededDeleteFlowPromise;

  assert.equal(succeededFlowResult.deleted, true);
  assert.equal(succeededFlowResult.reloadFailed, false);
  assert.equal(mutationBlockedInsideReset, true);
  assert.equal(stateClearedBeforeUnlock, true);
  assert.equal(state.isDeleting, false);
  assert.equal(mutationGuard.isLocked(), false);

  // Only AFTER clean post-deletion reset completes can new learner mutations proceed
  const postResetCreate = await attemptLearnerProfileMutation();
  assert.equal(postResetCreate.executed, true);
  assert.deepEqual(issuedRequests, ["POST /api/learners"]);
});

test("in-flight mutation leases block deletion until every concurrent write settles, release cleanly on rejection/throw, and coordinate atomically with DELETE", async () => {
  type Deferred<T> = {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
  };
  const createDeferred = <T>(): Deferred<T> => {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };

  let state = openDeleteAllDataConfirmation(
    createInitialLocalDataControlsState(),
    false,
  );
  state = updateDeleteAllDataInput(state, DELETE_ALL_DATA_CONFIRMATION_TEXT);

  let uiRefreshCount = 0;
  const mutationGuard = createLearnerDataMutationGuard(() => state, {
    onChange: () => {
      uiRefreshCount += 1;
      if (!mutationGuard.hasInFlightMutations()) {
        state = clearDeleteBlockedByInFlightMutationsError(state);
      }
    },
  });

  // Active application state & pending finalization that must stay untouched when deletion is blocked
  let activeLearnerId: string | null = "learner-1";
  let activePathId: string | null = "path-en";
  let resetCalls = 0;
  let deleteRequestCount = 0;
  const outboundWrites: string[] = [];

  const coordinator = new SessionFinalizationCoordinator({
    maxAutoAttempts: 1,
    retryBaseDelayMs: 0,
    sleepFn: async () => {},
    finalizeRequest: async (sessionId) => {
      const guarded = await mutationGuard.runAsync(
        "session_finalization",
        async () => {
          outboundWrites.push(`POST /api/sessions/${sessionId}/finalize`);
          return { ok: false as const, retryable: false };
        },
      );
      if (!guarded.executed) {
        return { ok: false, retryable: false };
      }
      return guarded.value;
    },
  });
  await coordinator.finalize(
    "sess-unsaved-1",
    "cancelled",
    [{ role: "user", text: "Unsaved transcript" }],
    "learner-1:path-en",
  );
  const pendingBefore = coordinator.getPendingRetry();
  assert.ok(pendingBefore);
  outboundWrites.length = 0;

  // 1. Start a pending POST /api/learners write via the production runAsync lease path
  const createLearnerDeferred = createDeferred<string>();
  let followUpRefreshRan = false;
  const learnerWritePromise = (async () => {
    let savedId: string | null = null;
    await mutationGuard.runAsync("learner_profile", async () => {
      outboundWrites.push("POST /api/learners");
      savedId = await createLearnerDeferred.promise;
    });
    // Read-only refresh runs AFTER the write lease is released
    assert.equal(mutationGuard.hasInFlightMutations(), false);
    if (savedId) {
      followUpRefreshRan = true;
    }
  })();

  assert.equal(mutationGuard.hasInFlightMutations(), true);
  assert.equal(mutationGuard.getInFlightMutationCount(), 1);
  assert.deepEqual(mutationGuard.getInFlightMutationKinds(), [
    "learner_profile",
  ]);
  assert.equal(mutationGuard.canBeginDeletion(), false);
  assert.equal(
    canConfirmDeleteAllData(state, false, mutationGuard.hasInFlightMutations()),
    false,
  );
  assert.ok(uiRefreshCount >= 1);

  // Attempt deletion while POST /api/learners is still pending -> MUST be blocked
  const blockedDelete = await executeConfirmedDeleteAllDataFlow({
    getState: () => state,
    setState: (next) => {
      state = next;
    },
    isVoiceBusy: () => false,
    mutationGuard,
    executeDelete: async () => {
      deleteRequestCount += 1;
      return {
        ok: true,
        data: { deletedLearnerCount: 1, deletedAt: "2026-12-20T19:00:00.000Z" },
      };
    },
    resetAllLocalState: () => {
      resetCalls += 1;
    },
    reloadLearners: async () => ({ ok: true }),
  });

  assert.equal(blockedDelete.started, false);
  assert.equal(blockedDelete.deleted, false);
  assert.equal(blockedDelete.blockedByInFlightMutations, true);
  assert.equal(deleteRequestCount, 0);
  assert.equal(resetCalls, 0);
  assert.equal(state.isDeleting, false);
  assert.equal(state.deleteConfirmOpen, true);
  assert.equal(state.deleteConfirmationInput, DELETE_ALL_DATA_CONFIRMATION_TEXT);
  assert.equal(state.deleteError, DELETE_BLOCKED_BY_IN_FLIGHT_MUTATIONS_MESSAGE);
  assert.equal(activeLearnerId, "learner-1");
  assert.equal(activePathId, "path-en");
  assert.equal(coordinator.getPendingRetry(), pendingBefore);

  // 2. Resolve the pending learner creation -> lease releases, transient error clears, deletion allowed
  createLearnerDeferred.resolve("learner-new");
  await learnerWritePromise;

  assert.equal(followUpRefreshRan, true);
  assert.equal(mutationGuard.hasInFlightMutations(), false);
  assert.equal(mutationGuard.getInFlightMutationCount(), 0);
  assert.equal(mutationGuard.canBeginDeletion(), true);
  assert.equal(state.deleteError, null);
  assert.equal(
    canConfirmDeleteAllData(state, false, mutationGuard.hasInFlightMutations()),
    true,
  );

  // 3. Rejections, synchronous throws, and duplicate manual releases never leak leases
  const failingDeferred = createDeferred<void>();
  const rejectedWrite = mutationGuard.runAsync("vocabulary_mutation", () => {
    outboundWrites.push("POST /api/learners/learner-1/paths/path-en/vocabulary");
    return failingDeferred.promise;
  });
  assert.equal(mutationGuard.getInFlightMutationCount(), 1);
  failingDeferred.reject(new Error("Simulated network failure"));
  await assert.rejects(rejectedWrite, /Simulated network failure/);
  assert.equal(mutationGuard.getInFlightMutationCount(), 0);
  assert.equal(mutationGuard.canBeginDeletion(), true);

  assert.throws(() => {
    mutationGuard.run("learner_context", () => {
      assert.equal(mutationGuard.getInFlightMutationCount(), 1);
      throw new Error("Simulated sync exception");
    });
  }, /Simulated sync exception/);
  assert.equal(mutationGuard.getInFlightMutationCount(), 0);

  const manualLease = mutationGuard.acquireLease("session_summary");
  assert.ok(manualLease);
  assert.equal(manualLease.isReleased, false);
  assert.equal(mutationGuard.getInFlightMutationCount(), 1);
  manualLease.release();
  manualLease.release(); // idempotent second release must not underflow
  assert.equal(manualLease.isReleased, true);
  assert.equal(mutationGuard.getInFlightMutationCount(), 0);

  // 4. Multiple concurrent mutation categories block deletion until ALL leases finish
  const concurrentCategories: Array<{
    kind: LearnerDataMutationKind;
    deferred: Deferred<void>;
    promise: Promise<unknown>;
  }> = [];
  for (const kind of [
    "learner_profile",
    "learning_path_settings",
    "vocabulary_mutation",
    "vocabulary_review",
    "session_summary",
    "observation_mutation",
    "practice_session_create",
    "session_finalization",
  ] as const) {
    const deferred = createDeferred<void>();
    const promise = mutationGuard.runAsync(kind, () => deferred.promise);
    concurrentCategories.push({ kind, deferred, promise });
  }

  assert.equal(
    mutationGuard.getInFlightMutationCount(),
    concurrentCategories.length,
  );
  assert.equal(mutationGuard.canBeginDeletion(), false);

  // Release all but the last lease — deletion must STAY blocked
  for (let i = 0; i < concurrentCategories.length - 1; i += 1) {
    concurrentCategories[i]!.deferred.resolve();
    await concurrentCategories[i]!.promise;
    assert.equal(mutationGuard.hasInFlightMutations(), true);
    assert.equal(mutationGuard.canBeginDeletion(), false);

    const stillBlocked = await executeConfirmedDeleteAllDataFlow({
      getState: () => state,
      setState: (next) => {
        state = next;
      },
      isVoiceBusy: () => false,
      mutationGuard,
      executeDelete: async () => {
        deleteRequestCount += 1;
        return {
          ok: true,
          data: { deletedLearnerCount: 1, deletedAt: "2026-12-20T19:00:00.000Z" },
        };
      },
      resetAllLocalState: () => {
        resetCalls += 1;
      },
      reloadLearners: async () => ({ ok: true }),
    });
    assert.equal(stillBlocked.started, false);
    assert.equal(stillBlocked.blockedByInFlightMutations, true);
    assert.equal(deleteRequestCount, 0);
  }

  // Release final lease -> deletion is immediately unblocked
  const lastConcurrent = concurrentCategories[concurrentCategories.length - 1]!;
  lastConcurrent.deferred.resolve();
  await lastConcurrent.promise;
  assert.equal(mutationGuard.getInFlightMutationCount(), 0);
  assert.equal(mutationGuard.canBeginDeletion(), true);
  assert.equal(state.deleteError, null);

  // 5 & 6. Start DELETE (deferred -> fails 409): new writes are blocked synchronously, and failure restores state/pending finalization
  outboundWrites.length = 0;
  const failedDeleteDeferred = createDeferred<LocalDataHttpResponse>();
  const failedDeletePromise = executeConfirmedDeleteAllDataFlow({
    getState: () => state,
    setState: (next) => {
      state = next;
    },
    isVoiceBusy: () => false,
    mutationGuard,
    executeDelete: (confirmationText) => {
      deleteRequestCount += 1;
      return executeDeleteAllLocalData({
        confirmationText,
        fetchFn: () => failedDeleteDeferred.promise,
      });
    },
    resetAllLocalState: () => {
      resetCalls += 1;
    },
    reloadLearners: async () => ({ ok: true }),
  });

  // Synchronously before the first network tick resolves, isDeleting is true and leases are rejected
  assert.equal(state.isDeleting, true);
  assert.equal(mutationGuard.isLocked(), true);
  assert.equal(mutationGuard.acquireLease("learner_profile"), null);
  const rejectedWhileDeleting = await mutationGuard.runAsync(
    "learner_profile",
    async () => {
      outboundWrites.push("POST /api/learners (must not run)");
    },
  );
  assert.equal(rejectedWhileDeleting.executed, false);
  const retryWhileDeleting = await coordinator.retryPending();
  assert.equal(retryWhileDeleting.outcome, "failed");
  assert.deepEqual(outboundWrites, []);

  failedDeleteDeferred.resolve(
    makeResponse(409, {
      error: {
        code: "CONFLICT",
        message: "Cannot delete all local data while another save or update is in progress.",
      },
    }),
  );
  const failedResult = await failedDeletePromise;
  assert.equal(failedResult.started, true);
  assert.equal(failedResult.deleted, false);
  assert.equal(resetCalls, 0);
  assert.equal(state.isDeleting, false);
  assert.equal(state.deleteConfirmOpen, true);
  assert.equal(state.deleteConfirmationInput, DELETE_ALL_DATA_CONFIRMATION_TEXT);
  assert.equal(activeLearnerId, "learner-1");
  assert.equal(coordinator.getPendingRetry(), pendingBefore);

  // 7. Start DELETE (deferred -> succeeds 200): lock stays active through resetAllLocalState and releases only afterward
  const succeededDeleteDeferred = createDeferred<LocalDataHttpResponse>();
  let leaseBlockedInsideReset = false;
  let resetFinishedBeforeUnlock = false;

  const succeededDeletePromise = executeConfirmedDeleteAllDataFlow({
    getState: () => state,
    setState: (next) => {
      if (state.isDeleting && !next.isDeleting && next.deleteNotice !== null) {
        resetFinishedBeforeUnlock =
          activeLearnerId === null &&
          activePathId === null &&
          coordinator.getPendingRetry() === null;
      }
      state = next;
    },
    isVoiceBusy: () => false,
    mutationGuard,
    executeDelete: (confirmationText) => {
      deleteRequestCount += 1;
      return executeDeleteAllLocalData({
        confirmationText,
        fetchFn: () => succeededDeleteDeferred.promise,
      });
    },
    resetAllLocalState: () => {
      resetCalls += 1;
      assert.equal(mutationGuard.isLocked(), true);
      leaseBlockedInsideReset =
        mutationGuard.acquireLease("learner_profile") === null;
      activeLearnerId = null;
      activePathId = null;
      coordinator.reset();
    },
    reloadLearners: async () => ({ ok: true }),
  });

  assert.equal(state.isDeleting, true);
  assert.equal(mutationGuard.acquireLease("vocabulary_mutation"), null);

  succeededDeleteDeferred.resolve(
    makeResponse(200, {
      data: {
        deletedLearnerCount: 1,
        deletedAt: "2026-12-20T19:05:00.000Z",
      },
    }),
  );
  const succeededResult = await succeededDeletePromise;
  assert.equal(succeededResult.started, true);
  assert.equal(succeededResult.deleted, true);
  assert.equal(resetCalls, 1);
  assert.equal(deleteRequestCount, 2);
  assert.equal(leaseBlockedInsideReset, true);
  assert.equal(resetFinishedBeforeUnlock, true);
  assert.equal(state.isDeleting, false);
  assert.equal(mutationGuard.isLocked(), false);
  assert.equal(mutationGuard.getInFlightMutationCount(), 0);

  // Fresh write after reset succeeds and releases its lease cleanly
  const postResetWrite = await mutationGuard.runAsync(
    "learner_profile",
    async () => {
      outboundWrites.push("POST /api/learners (post-reset)");
      return "fresh-learner";
    },
  );
  assert.equal(postResetWrite.executed, true);
  assert.equal(postResetWrite.value, "fresh-learner");
  assert.equal(mutationGuard.getInFlightMutationCount(), 0);
  assert.deepEqual(outboundWrites, ["POST /api/learners (post-reset)"]);

  // Verify production main.ts wires runAsync and mutationGuard into executeConfirmedDeleteAllDataFlow
  const mainTs = readFileSync(
    join(import.meta.dirname, "..", "src", "main.ts"),
    "utf8",
  );
  assert.equal(mainTs.includes('learnerDataMutationGuard.runAsync("learner_profile"'), true);
  assert.equal(mainTs.includes('"learning_path_settings"'), true);
  assert.equal(mainTs.includes('learnerDataMutationGuard.runAsync("vocabulary_mutation"'), true);
  assert.equal(mainTs.includes('learnerDataMutationGuard.runAsync("vocabulary_review"'), true);
  assert.equal(mainTs.includes('learnerDataMutationGuard.runAsync("session_summary"'), true);
  assert.equal(mainTs.includes('learnerDataMutationGuard.runAsync("observation_mutation"'), true);
  assert.equal(mainTs.includes('"practice_session_create"'), true);
  assert.equal(mainTs.includes('"practice_session_heartbeat"'), true);
  assert.equal(mainTs.includes('"session_finalization"'), true);
  assert.equal(mainTs.includes("mutationGuard: learnerDataMutationGuard"), true);
});


