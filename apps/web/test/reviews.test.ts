import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  VocabularyReviewQueueItem,
  VocabularyReviewQueueResponse,
} from "@mypersonaltutor/shared";
import {
  applyReviewQueueLoaded,
  applyReviewQueueLoadFailed,
  beginReviewSubmission,
  completeReviewSubmissionFailure,
  completeReviewSubmissionSuccess,
  createInitialReviewSessionState,
  formatReviewDueButtonLabel,
  formatReviewScheduleSummary,
  getCurrentReviewCard,
  getReviewEmptyStateMessage,
  reconcileReviewSubmissionError,
  resetReviewStateForContext,
  revealReviewAnswer,
} from "../src/reviews.js";

function makeQueueItem(id: string, term: string): VocabularyReviewQueueItem {
  return {
    item: {
      id,
      learningPathId: "path-en",
      term,
      normalizedTerm: term.toLowerCase(),
      meaning: `meaning of ${term}`,
      partOfSpeech: "phrase",
      exampleSentence: null,
      exampleTranslation: null,
      notes: null,
      sourceSessionId: null,
      status: "active",
      createdAt: "2026-12-18T10:00:00.000Z",
      updatedAt: "2026-12-18T10:00:00.000Z",
    },
    reviewState: {
      vocabularyItemId: id,
      cardState: "new",
      easeFactor: 2.5,
      intervalDays: 0,
      repetitions: 0,
      lapses: 0,
      dueAt: "2026-12-18T10:00:00.000Z",
      lastReviewedAt: null,
      updatedAt: "2026-12-18T10:00:00.000Z",
    },
  };
}

test("review state rejects stale queue responses and resets cleanly on learner/path context changes", () => {
  let state = resetReviewStateForContext("learner-1:path-en");
  state = { ...state, isOpen: true, isLoading: true };

  const enResponse: VocabularyReviewQueueResponse = {
    items: [makeQueueItem("v-1", "break the ice")],
    dueCount: 3,
    asOf: "2026-12-18T12:00:00.000Z",
  };

  state = applyReviewQueueLoaded(state, enResponse, "learner-1:path-en");
  assert.equal(state.dueCount, 3);
  assert.equal(getCurrentReviewCard(state)?.item.term, "break the ice");
  assert.equal(state.answerRevealed, false);

  // Switching to Portuguese immediately closes review mode and discards English items & count
  state = resetReviewStateForContext("learner-1:path-pt");
  assert.equal(state.isOpen, false);
  assert.equal(state.dueCount, null);
  assert.deepEqual(state.items, []);
  assert.equal(getCurrentReviewCard(state), null);

  // Late English queue response MUST be ignored
  const afterStale = applyReviewQueueLoaded(
    state,
    enResponse,
    "learner-1:path-en",
  );
  assert.equal(afterStale, state);
  assert.equal(afterStale.dueCount, null);
  assert.deepEqual(afterStale.items, []);

  // Failed Portuguese queue fetch must NOT restore English cards
  const afterFail = applyReviewQueueLoadFailed(
    state,
    "Network offline",
    "learner-1:path-pt",
  );
  assert.equal(afterFail.error, "Network offline");
  assert.deepEqual(afterFail.items, []);
  assert.equal(afterFail.dueCount, null);
});

test("review card reveal and submission guards prevent unrevealed submits, block duplicate clicks, and preserve context on error", () => {
  let state = resetReviewStateForContext("learner-1:path-en");
  state = { ...state, isOpen: true };
  state = applyReviewQueueLoaded(
    state,
    {
      items: [makeQueueItem("v-1", "call it a day")],
      dueCount: 1,
      asOf: "2026-12-18T12:00:00.000Z",
    },
    "learner-1:path-en",
  );

  // Rating before revealing answer is blocked
  const beforeReveal = beginReviewSubmission(state);
  assert.equal(beforeReveal.allowed, false);

  // Reveal answer enables submission
  state = revealReviewAnswer(state);
  assert.equal(state.answerRevealed, true);

  const firstClick = beginReviewSubmission(state);
  assert.equal(firstClick.allowed, true);
  assert.equal(firstClick.nextState.isSubmitting, true);

  // Rapid duplicate click while in flight is blocked
  const secondClick = beginReviewSubmission(firstClick.nextState);
  assert.equal(secondClick.allowed, false);

  // Submission failure preserves current card & revealed state and re-enables buttons
  const afterError = completeReviewSubmissionFailure(
    firstClick.nextState,
    "Server unavailable",
    "learner-1:path-en",
  );
  assert.equal(afterError.isSubmitting, false);
  assert.equal(afterError.answerRevealed, true);
  assert.equal(getCurrentReviewCard(afterError)?.item.id, "v-1");
  assert.equal(afterError.error, "Server unavailable");

  // Formatting helpers
  assert.equal(formatReviewDueButtonLabel(null), "Review Due");
  assert.equal(formatReviewDueButtonLabel(0), "Review Due (0)");
  assert.equal(formatReviewDueButtonLabel(4), "Review Due (4)");
  assert.match(
    formatReviewScheduleSummary("call it a day", "again", 0),
    /10 minutes/,
  );
  assert.match(formatReviewScheduleSummary("call it a day", "good", 1), /1 day/);
  assert.match(
    formatReviewScheduleSummary("call it a day", "easy", 4),
    /4 days/,
  );
});

test("successful review removes rated card before refresh, preserves remaining card order, clears due count, and survives refresh failure", () => {
  let state = resetReviewStateForContext("learner-1:path-en");
  state = { ...state, isOpen: true };
  state = applyReviewQueueLoaded(
    state,
    {
      items: [
        makeQueueItem("v-1", "break the ice"),
        makeQueueItem("v-2", "hit the road"),
        makeQueueItem("v-3", "under the weather"),
      ],
      dueCount: 3,
      asOf: "2026-12-18T12:00:00.000Z",
    },
    "learner-1:path-en",
  );

  state = revealReviewAnswer(state);
  const started = beginReviewSubmission(state);
  assert.equal(started.allowed, true);

  const notice = formatReviewScheduleSummary("break the ice", "good", 1);
  const afterPost = completeReviewSubmissionSuccess(
    started.nextState,
    "v-1",
    notice,
    "learner-1:path-en",
  );

  // Rated card is immediately removed, remaining order is preserved, dueCount is unknown until API responds
  assert.deepEqual(
    afterPost.items.map((entry) => entry.item.id),
    ["v-2", "v-3"],
  );
  assert.equal(afterPost.dueCount, null);
  assert.equal(formatReviewDueButtonLabel(afterPost.dueCount), "Review Due");
  assert.equal(afterPost.answerRevealed, false);
  assert.equal(afterPost.isSubmitting, false);
  assert.equal(afterPost.notice, notice);
  assert.equal(afterPost.error, null);

  // Context guard ignores late success for a different context
  const switchedContext = resetReviewStateForContext("learner-1:path-pt");
  assert.equal(
    completeReviewSubmissionSuccess(
      switchedContext,
      "v-1",
      notice,
      "learner-1:path-en",
    ),
    switchedContext,
  );

  // Failed queue refresh never restores v-1, keeps v-2 & v-3, keeps refresh error, and keeps dueCount unknown
  const loadingState = { ...afterPost, isLoading: true, error: null };
  const afterRefreshFail = applyReviewQueueLoadFailed(
    loadingState,
    "API returned HTTP 503",
    "learner-1:path-en",
  );
  assert.deepEqual(
    afterRefreshFail.items.map((entry) => entry.item.id),
    ["v-2", "v-3"],
  );
  assert.equal(afterRefreshFail.dueCount, null);
  assert.equal(afterRefreshFail.error, "API returned HTTP 503");
  assert.equal(afterRefreshFail.notice, notice);
  assert.equal(afterRefreshFail.isLoading, false);
});

test("empty queue after refresh failure explains retry instead of claiming learner is caught up", () => {
  let state = resetReviewStateForContext("learner-1:path-en");
  state = { ...state, isOpen: true };
  state = applyReviewQueueLoaded(
    state,
    {
      items: [makeQueueItem("v-1", "piece of cake")],
      dueCount: 1,
      asOf: "2026-12-18T12:00:00.000Z",
    },
    "learner-1:path-en",
  );

  state = revealReviewAnswer(state);
  const started = beginReviewSubmission(state);
  assert.equal(started.allowed, true);

  const afterPost = completeReviewSubmissionSuccess(
    started.nextState,
    "v-1",
    formatReviewScheduleSummary("piece of cake", "good", 1),
    "learner-1:path-en",
  );
  assert.deepEqual(afterPost.items, []);
  assert.equal(afterPost.dueCount, null);

  const afterRefreshFail = applyReviewQueueLoadFailed(
    { ...afterPost, isLoading: true, error: null },
    "Network offline",
    "learner-1:path-en",
  );

  // Must NOT claim the learner is caught up when queue refresh failed / due count is unknown
  const emptyMessage = getReviewEmptyStateMessage(afterRefreshFail, "English");
  assert.ok(emptyMessage);
  assert.doesNotMatch(emptyMessage, /all caught up/i);
  assert.match(emptyMessage, /could not refresh/i);
  assert.match(emptyMessage, /close and reopen review due/i);
  assert.equal(
    formatReviewDueButtonLabel(afterRefreshFail.dueCount),
    "Review Due",
  );

  // When refresh later succeeds with confirmed dueCount === 0, caught-up copy IS shown
  const afterConfirmedEmpty = applyReviewQueueLoaded(
    afterRefreshFail,
    { items: [], dueCount: 0, asOf: "2026-12-18T12:01:00.000Z" },
    "learner-1:path-en",
  );
  const caughtUpMessage = getReviewEmptyStateMessage(
    afterConfirmedEmpty,
    "English",
  );
  assert.ok(caughtUpMessage);
  assert.match(caughtUpMessage, /all caught up/i);
});

test("stale HTTP 409 triggers queue reconciliation and removes stale card while non-409 failures preserve card for retry", () => {
  let state = resetReviewStateForContext("learner-1:path-en");
  state = { ...state, isOpen: true };
  state = applyReviewQueueLoaded(
    state,
    {
      items: [
        makeQueueItem("v-1", "call it a day"),
        makeQueueItem("v-2", "cut corners"),
      ],
      dueCount: 2,
      asOf: "2026-12-18T12:00:00.000Z",
    },
    "learner-1:path-en",
  );

  state = revealReviewAnswer(state);
  const started = beginReviewSubmission(state);
  assert.equal(started.allowed, true);

  // 1. Unrelated 500 error preserves card, revealed state, and dueCount without refreshing queue
  const serverFailure = reconcileReviewSubmissionError(started.nextState, {
    status: 500,
    itemId: "v-1",
    itemTerm: "call it a day",
    errorMessage: "Internal server error",
    requestContextKey: "learner-1:path-en",
  });
  assert.equal(serverFailure.shouldRefreshQueue, false);
  assert.equal(getCurrentReviewCard(serverFailure.nextState)?.item.id, "v-1");
  assert.equal(serverFailure.nextState.answerRevealed, true);
  assert.equal(serverFailure.nextState.isSubmitting, false);
  assert.equal(serverFailure.nextState.dueCount, 2);
  assert.equal(serverFailure.nextState.error, "Internal server error");

  // 2. Network error (status: null) preserves card for retry
  const networkFailure = reconcileReviewSubmissionError(started.nextState, {
    status: null,
    itemId: "v-1",
    itemTerm: "call it a day",
    errorMessage: "Failed to fetch",
    requestContextKey: "learner-1:path-en",
  });
  assert.equal(networkFailure.shouldRefreshQueue, false);
  assert.equal(getCurrentReviewCard(networkFailure.nextState)?.item.id, "v-1");
  assert.equal(networkFailure.nextState.answerRevealed, true);

  // 3. Stale HTTP 409 removes v-1 immediately, clears dueCount, prevents immediate re-submit, and triggers refresh
  const conflict = reconcileReviewSubmissionError(started.nextState, {
    status: 409,
    itemId: "v-1",
    itemTerm: "call it a day",
    errorMessage:
      "Vocabulary entry is not due for review yet. Next eligible review time: 2026-12-19T12:00:00.000Z.",
    requestContextKey: "learner-1:path-en",
  });
  assert.equal(conflict.shouldRefreshQueue, true);
  assert.deepEqual(
    conflict.nextState.items.map((entry) => entry.item.id),
    ["v-2"],
  );
  assert.equal(conflict.nextState.dueCount, null);
  assert.equal(conflict.nextState.answerRevealed, false);
  assert.equal(conflict.nextState.isSubmitting, false);
  assert.equal(conflict.nextState.error, null);
  assert.ok(conflict.nextState.notice);
  assert.match(conflict.nextState.notice, /call it a day/);
  assert.match(conflict.nextState.notice, /not due for review yet/i);

  // Attempting to submit without revealing the next card is blocked
  assert.equal(beginReviewSubmission(conflict.nextState).allowed, false);

  // Conflict explanation notice is preserved after queue refresh succeeds
  const afterConflictRefresh = applyReviewQueueLoaded(
    { ...conflict.nextState, isLoading: true, error: null },
    {
      items: [makeQueueItem("v-2", "cut corners")],
      dueCount: 1,
      asOf: "2026-12-18T12:00:05.000Z",
    },
    "learner-1:path-en",
  );
  assert.equal(afterConflictRefresh.dueCount, 1);
  assert.equal(getCurrentReviewCard(afterConflictRefresh)?.item.id, "v-2");
  assert.equal(afterConflictRefresh.notice, conflict.nextState.notice);

  // Context mismatch guard blocks stale 409 from touching another path or triggering refresh
  const otherContext = resetReviewStateForContext("learner-2:path-pt");
  const ignoredConflict = reconcileReviewSubmissionError(otherContext, {
    status: 409,
    itemId: "v-1",
    itemTerm: "call it a day",
    errorMessage: "Archived",
    requestContextKey: "learner-1:path-en",
  });
  assert.equal(ignoredConflict.nextState, otherContext);
  assert.equal(ignoredConflict.shouldRefreshQueue, false);
  assert.equal(createInitialReviewSessionState().dueCount, null);
});
