import type {
  VocabularyReviewQueueItem,
  VocabularyReviewQueueResponse,
  VocabularyReviewRating,
} from "@mypersonaltutor/shared";

export interface ReviewSessionState {
  isOpen: boolean;
  contextKey: string | null;
  items: VocabularyReviewQueueItem[];
  dueCount: number | null;
  asOf: string | null;
  answerRevealed: boolean;
  isLoading: boolean;
  isSubmitting: boolean;
  error: string | null;
  notice: string | null;
}

/** Create an empty initial review session state. */
export function createInitialReviewSessionState(): ReviewSessionState {
  return {
    isOpen: false,
    contextKey: null,
    items: [],
    dueCount: null,
    asOf: null,
    answerRevealed: false,
    isLoading: false,
    isSubmitting: false,
    error: null,
    notice: null,
  };
}

/**
 * Reset review mode and discard any previous path's queue/count immediately
 * whenever the active learner or learning path changes.
 */
export function resetReviewStateForContext(
  nextContextKey: string | null,
): ReviewSessionState {
  return {
    ...createInitialReviewSessionState(),
    contextKey: nextContextKey,
  };
}

/** Return the active review card at the front of the due queue, if any. */
export function getCurrentReviewCard(
  state: Readonly<ReviewSessionState>,
): VocabularyReviewQueueItem | null {
  return state.items[0] ?? null;
}

/** Apply a successful due-queue API response if its context still matches. */
export function applyReviewQueueLoaded(
  state: Readonly<ReviewSessionState>,
  response: Readonly<VocabularyReviewQueueResponse>,
  responseContextKey: string,
): ReviewSessionState {
  if (state.contextKey !== responseContextKey) {
    return state;
  }

  const prevCardId = state.items[0]?.item.id ?? null;
  const nextCardId = response.items[0]?.item.id ?? null;
  const keepRevealed =
    prevCardId !== null && prevCardId === nextCardId && state.answerRevealed;

  return {
    ...state,
    items: [...response.items],
    dueCount: response.dueCount,
    asOf: response.asOf,
    answerRevealed: keepRevealed,
    isLoading: false,
    isSubmitting: false,
    error: null,
  };
}

/** Apply a failed due-queue fetch without restoring stale cards from another path. */
export function applyReviewQueueLoadFailed(
  state: Readonly<ReviewSessionState>,
  errorMessage: string,
  requestContextKey: string,
): ReviewSessionState {
  if (state.contextKey !== requestContextKey) {
    return state;
  }

  return {
    ...state,
    isLoading: false,
    isSubmitting: false,
    error: errorMessage,
  };
}

/** Reveal the answer on the current card only when a card is active and idle. */
export function revealReviewAnswer(
  state: Readonly<ReviewSessionState>,
): ReviewSessionState {
  if (!state.isOpen || state.isLoading || state.isSubmitting) {
    return state;
  }
  if (!getCurrentReviewCard(state)) {
    return state;
  }

  return {
    ...state,
    answerRevealed: true,
    error: null,
  };
}

/**
 * Guard rating submission against unrevealed answers, empty queues, and rapid
 * duplicate clicks while a submission is already in flight.
 */
export function beginReviewSubmission(state: Readonly<ReviewSessionState>): {
  allowed: boolean;
  nextState: ReviewSessionState;
} {
  if (
    !state.isOpen ||
    state.isLoading ||
    state.isSubmitting ||
    !state.answerRevealed ||
    !getCurrentReviewCard(state)
  ) {
    return { allowed: false, nextState: state };
  }

  return {
    allowed: true,
    nextState: {
      ...state,
      isSubmitting: true,
      error: null,
      notice: null,
    },
  };
}

export interface ReviewSubmissionErrorResult {
  nextState: ReviewSessionState;
  shouldRefreshQueue: boolean;
}

/**
 * Immediately remove a successfully reviewed card from the cached queue and
 * clear the due count until the API returns a fresh queue snapshot.
 */
export function completeReviewSubmissionSuccess(
  state: Readonly<ReviewSessionState>,
  reviewedItemId: string,
  noticeMessage: string,
  requestContextKey: string,
): ReviewSessionState {
  if (state.contextKey !== requestContextKey) {
    return state;
  }

  return {
    ...state,
    items: state.items.filter((entry) => entry.item.id !== reviewedItemId),
    dueCount: null,
    answerRevealed: false,
    isSubmitting: false,
    error: null,
    notice: noticeMessage,
  };
}

/** Preserve current card and revealed state when a rating POST fails. */
export function completeReviewSubmissionFailure(
  state: Readonly<ReviewSessionState>,
  errorMessage: string,
  requestContextKey: string,
): ReviewSessionState {
  if (state.contextKey !== requestContextKey) {
    return state;
  }

  return {
    ...state,
    isSubmitting: false,
    error: errorMessage,
  };
}

/** Format a clear user-facing explanation when a card is no longer eligible (HTTP 409). */
export function formatReviewConflictNotice(
  term: string,
  errorMessage: string,
): string {
  return `Skipped "${term}" — ${errorMessage}`;
}

/**
 * Reconcile a non-OK review submission response:
 * - HTTP 409 removes the stale card, clears the due count, preserves an
 *   explanation across the subsequent refresh, and triggers queue refresh.
 * - All other HTTP errors or network failures preserve the card for retry.
 */
export function reconcileReviewSubmissionError(
  state: Readonly<ReviewSessionState>,
  options: {
    status: number | null;
    itemId: string;
    itemTerm: string;
    errorMessage: string;
    requestContextKey: string;
  },
): ReviewSubmissionErrorResult {
  if (state.contextKey !== options.requestContextKey) {
    return { nextState: state, shouldRefreshQueue: false };
  }

  if (options.status === 409) {
    return {
      nextState: {
        ...state,
        items: state.items.filter((entry) => entry.item.id !== options.itemId),
        dueCount: null,
        answerRevealed: false,
        isSubmitting: false,
        error: null,
        notice: formatReviewConflictNotice(
          options.itemTerm,
          options.errorMessage,
        ),
      },
      shouldRefreshQueue: true,
    };
  }

  return {
    nextState: completeReviewSubmissionFailure(
      state,
      options.errorMessage,
      options.requestContextKey,
    ),
    shouldRefreshQueue: false,
  };
}

/**
 * Compute the review panel empty-state copy when no cached card is available.
 * Never claims the learner is caught up when a refresh failed or due count is unknown.
 */
export function getReviewEmptyStateMessage(
  state: Readonly<ReviewSessionState>,
  targetLanguage: string | null,
): string | null {
  if (getCurrentReviewCard(state) !== null) {
    return null;
  }

  if (state.isLoading) {
    return "Loading due vocabulary…";
  }

  if (state.error !== null || state.dueCount === null) {
    return "Could not refresh the due review queue. Close and reopen Review Due to retry.";
  }

  if (state.dueCount === 0) {
    return targetLanguage
      ? `You're all caught up — no vocabulary entries are due for ${targetLanguage} right now.`
      : "You're all caught up.";
  }

  return "Close and reopen Review Due to load remaining due vocabulary entries.";
}

/** Format the Review Due entry button label using API-provided due count. */
export function formatReviewDueButtonLabel(dueCount: number | null): string {
  if (dueCount === null) {
    return "Review Due";
  }
  return `Review Due (${dueCount})`;
}

/** Format a concise confirmation message after recording a review rating. */
export function formatReviewScheduleSummary(
  term: string,
  rating: VocabularyReviewRating,
  intervalDays: number,
): string {
  const ratingLabel = rating.charAt(0).toUpperCase() + rating.slice(1);
  const nextLabel =
    intervalDays === 0
      ? "in 10 minutes"
      : intervalDays === 1
        ? "in 1 day"
        : `in ${intervalDays} days`;

  return `Recorded "${ratingLabel}" for "${term}" — next review ${nextLabel}.`;
}
