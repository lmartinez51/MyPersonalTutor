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
