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
  createInitialReviewSessionState,
  formatReviewDueButtonLabel,
  formatReviewScheduleSummary,
  getCurrentReviewCard,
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
