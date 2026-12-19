import assert from "node:assert/strict";
import { test } from "node:test";
import type { PracticeSessionSummary } from "@mypersonaltutor/shared";
import {
  applySessionSummaryLoaded,
  applySessionSummaryLoadFailed,
  applySessionSummarySaved,
  applySessionSummarySaveFailed,
  beginSessionSummarySave,
  buildSessionSummaryContextKey,
  buildSessionSummaryUrl,
  closeSessionSummaryEditor,
  createInitialSessionSummaryState,
  isSessionEligibleForReflection,
  openSessionSummaryEditor,
  resetSessionSummaryForContext,
  type SessionSummaryTarget,
} from "../src/session-summary.js";

function makeSession(
  overrides: Partial<SessionSummaryTarget> & { id: string },
): SessionSummaryTarget {
  return {
    id: overrides.id,
    topic: overrides.topic ?? "Ordering coffee",
    targetLanguage: overrides.targetLanguage ?? "English",
    status: overrides.status ?? "completed",
  };
}

function makeSummary(
  overrides: Partial<PracticeSessionSummary> & { sessionId: string },
): PracticeSessionSummary {
  return {
    sessionId: overrides.sessionId,
    summary: overrides.summary ?? "Practiced ordering coffee politely.",
    strengths: overrides.strengths ?? "Clear pronunciation.",
    corrections: overrides.corrections ?? "Used 'much' instead of 'many'.",
    nextSessionFocus:
      overrides.nextSessionFocus ?? "Practice countable nouns.",
    createdAt: overrides.createdAt ?? "2026-12-18T10:25:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-18T10:25:00.000Z",
  };
}

test("only terminal sessions (completed or cancelled) expose the reflection action", () => {
  assert.equal(isSessionEligibleForReflection({ status: "completed" }), true);
  assert.equal(isSessionEligibleForReflection({ status: "cancelled" }), true);
  assert.equal(isSessionEligibleForReflection({ status: "active" }), false);
  assert.equal(isSessionEligibleForReflection({ status: "planned" }), false);

  const initial = createInitialSessionSummaryState("learner-1:path-en");
  const activeAttempt = openSessionSummaryEditor(
    initial,
    makeSession({ id: "sess-active", status: "active" }),
    "learner-1:path-en",
  );
  assert.equal(activeAttempt.allowed, false);
  assert.equal(activeAttempt.nextState.isOpen, false);

  const plannedAttempt = openSessionSummaryEditor(
    initial,
    makeSession({ id: "sess-planned", status: "planned" }),
    "learner-1:path-en",
  );
  assert.equal(plannedAttempt.allowed, false);
  assert.equal(plannedAttempt.nextState.isOpen, false);

  const cancelledAttempt = openSessionSummaryEditor(
    initial,
    makeSession({ id: "sess-cancelled", status: "cancelled" }),
    "learner-1:path-en",
  );
  assert.equal(cancelledAttempt.allowed, true);
  assert.equal(cancelledAttempt.nextState.isOpen, true);
});

test("opening a session loads null as empty fields and loads an existing summary into all four fields", () => {
  const contextKey = buildSessionSummaryContextKey("learner-1", "path-en");
  let state = createInitialSessionSummaryState(contextKey);

  // 1. Open session with no saved summary (null)
  const openedEmpty = openSessionSummaryEditor(
    state,
    makeSession({ id: "sess-1", topic: "Cafe dialog", status: "completed" }),
    contextKey,
  );
  assert.equal(openedEmpty.allowed, true);
  assert.equal(openedEmpty.url, "/api/sessions/sess-1/summary");
  assert.equal(openedEmpty.nextState.isLoading, true);

  state = applySessionSummaryLoaded(
    openedEmpty.nextState,
    null,
    openedEmpty.guard,
  );
  assert.equal(state.isOpen, true);
  assert.equal(state.isLoading, false);
  assert.deepEqual(state.draft, {
    summary: "",
    strengths: "",
    corrections: "",
    nextSessionFocus: "",
  });

  // 2. Open session with an existing summary -> all 4 fields populated
  const openedExisting = openSessionSummaryEditor(
    state,
    makeSession({
      id: "sess-2",
      topic: "Hotel check-in",
      targetLanguage: "Portuguese",
      status: "completed",
    }),
    contextKey,
  );
  assert.equal(openedExisting.allowed, true);

  const existingSummary = makeSummary({
    sessionId: "sess-2",
    summary: "Practiced hotel check-in phrases.",
    strengths: "Remembered polite greetings.",
    corrections: "Need to review room numbers.",
    nextSessionFocus: "Practice asking for directions.",
  });
  state = applySessionSummaryLoaded(
    openedExisting.nextState,
    existingSummary,
    openedExisting.guard,
  );
  assert.equal(state.isLoading, false);
  assert.equal(state.session?.topic, "Hotel check-in");
  assert.equal(state.session?.targetLanguage, "Portuguese");
  assert.deepEqual(state.draft, {
    summary: "Practiced hotel check-in phrases.",
    strengths: "Remembered polite greetings.",
    corrections: "Need to review room numbers.",
    nextSessionFocus: "Practice asking for directions.",
  });
});

test("saving a new reflection sends PUT with all four fields, blocks duplicate saves, preserves content on failure, and closes with external confirmation on success", () => {
  const contextKey = "learner-1:path-en";
  let state = createInitialSessionSummaryState(contextKey);

  const opened = openSessionSummaryEditor(
    state,
    makeSession({ id: "sess-1", status: "completed" }),
    contextKey,
  );
  assert.equal(opened.allowed, true);
  state = applySessionSummaryLoaded(opened.nextState, null, opened.guard);

  // Blank summary fails locally while preserving entered optional fields
  const blankAttempt = beginSessionSummarySave(state, {
    summary: "   ",
    strengths: "Spoke confidently.",
    corrections: "",
    nextSessionFocus: "",
  });
  assert.equal(blankAttempt.allowed, false);
  assert.equal(blankAttempt.nextState.isOpen, true);
  assert.ok(blankAttempt.nextState.error);
  assert.equal(blankAttempt.nextState.notice, null);
  assert.equal(blankAttempt.nextState.draft.strengths, "Spoke confidently.");

  // Valid save produces PUT URL and complete 4-field payload
  const draft = {
    summary: "  Practiced past tense verbs.\nUsed irregular forms.  ",
    strengths: "Kept speaking in English.",
    corrections: "Conjugation of 'bring' -> 'brought'.",
    nextSessionFocus: "Review irregular past participles.",
  };
  const started = beginSessionSummarySave(state, draft);
  assert.equal(started.allowed, true);
  assert.equal(started.url, buildSessionSummaryUrl("sess-1"));
  assert.equal(started.url, "/api/sessions/sess-1/summary");
  assert.deepEqual(started.payload, {
    summary: "Practiced past tense verbs.\nUsed irregular forms.",
    strengths: "Kept speaking in English.",
    corrections: "Conjugation of 'bring' -> 'brought'.",
    nextSessionFocus: "Review irregular past participles.",
  });
  assert.equal(started.nextState.isSaving, true);

  // Duplicate save attempt while PUT is in flight is blocked
  const duplicate = beginSessionSummarySave(started.nextState, draft);
  assert.equal(duplicate.allowed, false);

  // Failed save keeps editor open, keeps session selected, preserves all 4 fields, and allows retry
  const afterFailure = applySessionSummarySaveFailed(
    started.nextState,
    "API returned HTTP 503",
    started.guard,
  );
  assert.equal(afterFailure.isOpen, true);
  assert.equal(afterFailure.session?.id, "sess-1");
  assert.equal(afterFailure.isSaving, false);
  assert.equal(afterFailure.error, "API returned HTTP 503");
  assert.equal(afterFailure.notice, null);
  assert.deepEqual(afterFailure.draft, draft);

  // Retry create succeeds -> closes editor, clears session editing state, advances guards, and shows external confirmation
  const retry = beginSessionSummarySave(afterFailure, draft);
  assert.equal(retry.allowed, true);
  const afterCreateSuccess = applySessionSummarySaved(
    retry.nextState,
    makeSummary({
      sessionId: "sess-1",
      summary: retry.payload.summary,
      strengths: retry.payload.strengths ?? "",
      corrections: retry.payload.corrections ?? "",
      nextSessionFocus: retry.payload.nextSessionFocus ?? "",
    }),
    retry.guard,
  );
  assert.equal(afterCreateSuccess.isOpen, false);
  assert.equal(afterCreateSuccess.session, null);
  assert.equal(afterCreateSuccess.isLoading, false);
  assert.equal(afterCreateSuccess.isSaving, false);
  assert.equal(afterCreateSuccess.error, null);
  assert.equal(afterCreateSuccess.notice, "Reflection saved successfully.");
  assert.deepEqual(afterCreateSuccess.draft, {
    summary: "",
    strengths: "",
    corrections: "",
    nextSessionFocus: "",
  });
  assert.ok(afterCreateSuccess.loadSeq > retry.nextState.loadSeq);
  assert.ok(afterCreateSuccess.saveSeq > retry.nextState.saveSeq);
});

test("editing an existing reflection also closes the editor automatically and displays the external confirmation", () => {
  const contextKey = "learner-1:path-en";
  const initial = createInitialSessionSummaryState(contextKey);

  const opened = openSessionSummaryEditor(
    initial,
    makeSession({ id: "sess-edit", topic: "Travel planning", status: "completed" }),
    contextKey,
  );
  assert.equal(opened.allowed, true);

  const existing = makeSummary({
    sessionId: "sess-edit",
    summary: "Original reflection text.",
    strengths: "Good listening comprehension.",
    corrections: "Preposition choice.",
    nextSessionFocus: "Airport check-in.",
  });
  const loaded = applySessionSummaryLoaded(
    opened.nextState,
    existing,
    opened.guard,
  );
  assert.equal(loaded.isOpen, true);
  assert.equal(loaded.draft.summary, "Original reflection text.");

  const editedDraft = {
    summary: "Updated reflection text after reviewing notes.",
    strengths: "Good listening comprehension and pacing.",
    corrections: "Preposition choice with 'at' vs 'in'.",
    nextSessionFocus: "Airport check-in and luggage questions.",
  };
  const started = beginSessionSummarySave(loaded, editedDraft);
  assert.equal(started.allowed, true);

  const afterEditSave = applySessionSummarySaved(
    started.nextState,
    makeSummary({
      sessionId: "sess-edit",
      summary: editedDraft.summary,
      strengths: editedDraft.strengths,
      corrections: editedDraft.corrections,
      nextSessionFocus: editedDraft.nextSessionFocus,
      updatedAt: "2026-12-18T11:00:00.000Z",
    }),
    started.guard,
  );

  assert.equal(afterEditSave.isOpen, false);
  assert.equal(afterEditSave.session, null);
  assert.equal(afterEditSave.isSaving, false);
  assert.equal(afterEditSave.error, null);
  assert.equal(afterEditSave.notice, "Reflection saved successfully.");

  // Switching learner/path clears the external confirmation notice
  const afterContextSwitch = resetSessionSummaryForContext(
    afterEditSave,
    "learner-1:path-pt",
  );
  assert.equal(afterContextSwitch.notice, null);
});

test("canceling closes the editor without saving, discards unsaved changes, and invalidates pending GET and PUT responses", () => {
  const contextKey = "learner-1:path-en";
  const initial = createInitialSessionSummaryState(contextKey);
  const opened = openSessionSummaryEditor(
    initial,
    makeSession({ id: "sess-1", status: "completed" }),
    contextKey,
  );
  assert.equal(opened.allowed, true);

  // Cancel while GET is still pending
  const closedDuringLoad = closeSessionSummaryEditor(opened.nextState);
  assert.equal(closedDuringLoad.isOpen, false);
  assert.equal(closedDuringLoad.session, null);
  assert.equal(closedDuringLoad.notice, null);

  // Late GET response must NOT reopen or populate the editor
  const afterLateGet = applySessionSummaryLoaded(
    closedDuringLoad,
    makeSummary({ sessionId: "sess-1" }),
    opened.guard,
  );
  assert.equal(afterLateGet, closedDuringLoad);
  assert.equal(afterLateGet.isOpen, false);

  // Open, load, start PUT, then cancel before PUT finishes
  const reopened = openSessionSummaryEditor(
    closedDuringLoad,
    makeSession({ id: "sess-1", status: "completed" }),
    contextKey,
  );
  assert.equal(reopened.allowed, true);
  const loaded = applySessionSummaryLoaded(
    reopened.nextState,
    null,
    reopened.guard,
  );
  const saving = beginSessionSummarySave(loaded, {
    summary: "Draft text",
    strengths: "",
    corrections: "",
    nextSessionFocus: "",
  });
  assert.equal(saving.allowed, true);

  const closedDuringSave = closeSessionSummaryEditor(saving.nextState);
  assert.equal(closedDuringSave.isOpen, false);
  assert.equal(closedDuringSave.notice, null);

  // Late PUT completion or failure must NOT mutate closed state or show a saved notice
  assert.equal(
    applySessionSummarySaved(
      closedDuringSave,
      makeSummary({ sessionId: "sess-1", summary: "Draft text" }),
      saving.guard,
    ),
    closedDuringSave,
  );
  assert.equal(
    applySessionSummarySaveFailed(
      closedDuringSave,
      "Network error",
      saving.guard,
    ),
    closedDuringSave,
  );
});

test("stale GET and PUT responses cannot overwrite or close an editor displaying a different session or learner/path context", () => {
  const enContext = "learner-1:path-en";
  const ptContext = "learner-1:path-pt";
  const otherLearnerContext = "learner-2:path-en-2";

  // 1. Stale GET from Session A cannot overwrite Session B
  const initial = createInitialSessionSummaryState(enContext);
  const openA = openSessionSummaryEditor(
    initial,
    makeSession({ id: "sess-A", topic: "Topic A", status: "completed" }),
    enContext,
  );
  assert.equal(openA.allowed, true);

  // User immediately switches to Session B before Session A GET resolves
  const openB = openSessionSummaryEditor(
    openA.nextState,
    makeSession({ id: "sess-B", topic: "Topic B", status: "completed" }),
    enContext,
  );
  assert.equal(openB.allowed, true);

  // Session B loads first
  const loadedB = applySessionSummaryLoaded(
    openB.nextState,
    makeSummary({ sessionId: "sess-B", summary: "Session B reflection" }),
    openB.guard,
  );
  assert.equal(loadedB.draft.summary, "Session B reflection");

  // Late Session A GET arrives (both success and error paths) -> MUST be ignored
  const afterStaleGetA = applySessionSummaryLoaded(
    loadedB,
    makeSummary({ sessionId: "sess-A", summary: "Stale Session A reflection" }),
    openA.guard,
  );
  assert.equal(afterStaleGetA, loadedB);
  assert.equal(afterStaleGetA.session?.id, "sess-B");
  assert.equal(afterStaleGetA.draft.summary, "Session B reflection");

  const afterStaleGetFailA = applySessionSummaryLoadFailed(
    loadedB,
    "Stale Session A load error",
    openA.guard,
  );
  assert.equal(afterStaleGetFailA, loadedB);
  assert.equal(afterStaleGetFailA.error, null);

  // 2. Stale successful PUT from Session B MUST NOT close or modify Session C
  const saveB = beginSessionSummarySave(loadedB, {
    summary: "Saving Session B",
    strengths: "",
    corrections: "",
    nextSessionFocus: "",
  });
  assert.equal(saveB.allowed, true);

  const openC = openSessionSummaryEditor(
    saveB.nextState,
    makeSession({ id: "sess-C", topic: "Topic C", status: "cancelled" }),
    enContext,
  );
  assert.equal(openC.allowed, true);
  const loadedC = applySessionSummaryLoaded(
    openC.nextState,
    null,
    openC.guard,
  );

  // Late Session B PUT resolves -> MUST keep Session C open with no saved notice
  const afterStalePutB = applySessionSummarySaved(
    loadedC,
    makeSummary({ sessionId: "sess-B", summary: "Saving Session B" }),
    saveB.guard,
  );
  assert.equal(afterStalePutB, loadedC);
  assert.equal(afterStalePutB.isOpen, true);
  assert.equal(afterStalePutB.session?.id, "sess-C");
  assert.equal(afterStalePutB.draft.summary, "");
  assert.equal(afterStalePutB.notice, null);

  // 3. Stale PUT cannot modify another learning path or another learner context
  const saveC = beginSessionSummarySave(loadedC, {
    summary: "English Session C reflection",
    strengths: "",
    corrections: "",
    nextSessionFocus: "",
  });
  assert.equal(saveC.allowed, true);

  const switchedToPt = resetSessionSummaryForContext(
    saveC.nextState,
    ptContext,
  );
  assert.equal(switchedToPt.isOpen, false);
  assert.equal(switchedToPt.contextKey, ptContext);

  assert.equal(
    applySessionSummarySaved(
      switchedToPt,
      makeSummary({
        sessionId: "sess-C",
        summary: "English Session C reflection",
      }),
      saveC.guard,
    ),
    switchedToPt,
  );

  // Even if another learner opens an editor, stale PUT from learner-1 cannot close or touch it
  const switchedToLearner2 = resetSessionSummaryForContext(
    switchedToPt,
    otherLearnerContext,
  );
  const openLearner2 = openSessionSummaryEditor(
    switchedToLearner2,
    makeSession({ id: "sess-L2", topic: "Learner 2 session" }),
    otherLearnerContext,
  );
  assert.equal(openLearner2.allowed, true);

  const afterCrossLearnerStalePut = applySessionSummarySaved(
    openLearner2.nextState,
    makeSummary({ sessionId: "sess-C", summary: "Leaked reflection" }),
    saveC.guard,
  );
  assert.equal(afterCrossLearnerStalePut, openLearner2.nextState);
  assert.equal(afterCrossLearnerStalePut.isOpen, true);
  assert.equal(afterCrossLearnerStalePut.session?.id, "sess-L2");
});
