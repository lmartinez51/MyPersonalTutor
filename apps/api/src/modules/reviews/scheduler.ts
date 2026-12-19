import type {
  VocabularyReviewCardState,
  VocabularyReviewRating,
  VocabularyReviewState,
} from "@mypersonaltutor/shared";

export const INITIAL_EASE_FACTOR = 2.5;
export const MIN_EASE_FACTOR = 1.3;
export const MAX_EASE_FACTOR = 2.8;
export const MIN_REVIEW_INTERVAL_DAYS = 1;
export const MAX_REVIEW_INTERVAL_DAYS = 365;
export const LEARNING_STEP_MINUTES = 10;

const MS_PER_MINUTE = 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function addMinutesUtc(now: Date, minutes: number): string {
  return new Date(now.getTime() + minutes * MS_PER_MINUTE).toISOString();
}

function addDaysUtc(now: Date, days: number): string {
  return new Date(now.getTime() + days * MS_PER_DAY).toISOString();
}

function clampEaseFactor(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Math.min(MAX_EASE_FACTOR, Math.max(MIN_EASE_FACTOR, rounded));
}

function clampIntervalDays(days: number): number {
  return Math.min(
    MAX_REVIEW_INTERVAL_DAYS,
    Math.max(MIN_REVIEW_INTERVAL_DAYS, days),
  );
}

/**
 * Exact ceiling multiplication for integer day intervals and 2-decimal-place
 * multipliers/ease factors, avoiding binary floating-point drift (e.g. 15 * 2.2).
 */
function ceilScaledInterval(intervalDays: number, factor: number): number {
  const scaledFactor = Math.round(factor * 100);
  return Math.ceil((intervalDays * scaledFactor) / 100);
}

/** Create the initial immediately-due review state for a newly created vocabulary item. */
export function createInitialReviewState(
  vocabularyItemId: string,
  createdAt: string,
): VocabularyReviewState {
  return {
    vocabularyItemId,
    cardState: "new",
    easeFactor: INITIAL_EASE_FACTOR,
    intervalDays: 0,
    repetitions: 0,
    lapses: 0,
    dueAt: createdAt,
    lastReviewedAt: null,
    updatedAt: createdAt,
  };
}

/**
 * Pure, deterministic SM-2-inspired spaced-repetition scheduler.
 * Never mutates the input review state or input Date, and never reads the system clock.
 */
export function scheduleNextReview(
  currentState: Readonly<VocabularyReviewState>,
  rating: VocabularyReviewRating,
  now: Date,
): VocabularyReviewState {
  const nowMs = now.getTime();
  if (Number.isNaN(nowMs)) {
    throw new RangeError("Review timestamp must be a valid Date");
  }
  const nowIso = new Date(nowMs).toISOString();

  let nextCardState: VocabularyReviewCardState;
  let nextEaseFactor = currentState.easeFactor;
  let nextIntervalDays: number;
  let nextRepetitions: number;
  let nextLapses = currentState.lapses;
  let nextDueAt: string;

  if (currentState.cardState !== "review") {
    // Starting state is "new", "learning", or "relearning".
    switch (rating) {
      case "again": {
        nextCardState =
          currentState.cardState === "relearning" ? "relearning" : "learning";
        nextIntervalDays = 0;
        nextDueAt = addMinutesUtc(now, LEARNING_STEP_MINUTES);
        nextRepetitions = 0;
        break;
      }
      case "hard": {
        nextCardState = "learning";
        nextIntervalDays = 1;
        nextDueAt = addDaysUtc(now, 1);
        nextRepetitions = 0;
        break;
      }
      case "good": {
        nextCardState = "review";
        nextIntervalDays = 1;
        nextDueAt = addDaysUtc(now, 1);
        nextRepetitions = 1;
        break;
      }
      case "easy": {
        nextCardState = "review";
        nextIntervalDays = 4;
        nextDueAt = addDaysUtc(now, 4);
        nextRepetitions = 1;
        break;
      }
    }
  } else {
    // Starting state is "review".
    switch (rating) {
      case "again": {
        nextCardState = "relearning";
        nextIntervalDays = 0;
        nextDueAt = addMinutesUtc(now, LEARNING_STEP_MINUTES);
        nextRepetitions = 0;
        nextLapses = currentState.lapses + 1;
        nextEaseFactor = clampEaseFactor(currentState.easeFactor - 0.2);
        break;
      }
      case "hard": {
        nextCardState = "review";
        const candidate = Math.max(
          currentState.intervalDays + 1,
          ceilScaledInterval(currentState.intervalDays, 1.2),
        );
        nextIntervalDays = clampIntervalDays(candidate);
        nextDueAt = addDaysUtc(now, nextIntervalDays);
        nextRepetitions = currentState.repetitions + 1;
        nextEaseFactor = clampEaseFactor(currentState.easeFactor - 0.15);
        break;
      }
      case "good": {
        nextCardState = "review";
        const rawGood =
          currentState.repetitions === 1
            ? 6
            : ceilScaledInterval(
                currentState.intervalDays,
                currentState.easeFactor,
              );
        nextIntervalDays = clampIntervalDays(rawGood);
        nextDueAt = addDaysUtc(now, nextIntervalDays);
        nextRepetitions = currentState.repetitions + 1;
        break;
      }
      case "easy": {
        nextCardState = "review";
        const rawGood =
          currentState.repetitions === 1
            ? 6
            : ceilScaledInterval(
                currentState.intervalDays,
                currentState.easeFactor,
              );
        const goodInterval = clampIntervalDays(rawGood);
        nextIntervalDays = clampIntervalDays(
          ceilScaledInterval(goodInterval, 1.3),
        );
        nextDueAt = addDaysUtc(now, nextIntervalDays);
        nextRepetitions = currentState.repetitions + 1;
        nextEaseFactor = clampEaseFactor(currentState.easeFactor + 0.15);
        break;
      }
    }
  }

  return {
    vocabularyItemId: currentState.vocabularyItemId,
    cardState: nextCardState,
    easeFactor: nextEaseFactor,
    intervalDays: nextIntervalDays,
    repetitions: nextRepetitions,
    lapses: nextLapses,
    dueAt: nextDueAt,
    lastReviewedAt: nowIso,
    updatedAt: nowIso,
  };
}
