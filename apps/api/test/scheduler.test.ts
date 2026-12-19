import assert from "node:assert/strict";
import { test } from "node:test";
import type { VocabularyReviewState } from "@mypersonaltutor/shared";
import {
  createInitialReviewState,
  MAX_EASE_FACTOR,
  MAX_REVIEW_INTERVAL_DAYS,
  MIN_EASE_FACTOR,
  scheduleNextReview,
} from "../src/modules/reviews/scheduler.js";

const NOW = new Date("2026-12-18T12:00:00.000Z");
const PLUS_10_MIN = "2026-12-18T12:10:00.000Z";
const PLUS_1_DAY = "2026-12-19T12:00:00.000Z";
const PLUS_4_DAYS = "2026-12-22T12:00:00.000Z";
const PLUS_6_DAYS = "2026-12-24T12:00:00.000Z";
const PLUS_8_DAYS = "2026-12-26T12:00:00.000Z";

function makeState(
  overrides: Partial<VocabularyReviewState> = {},
): VocabularyReviewState {
  return {
    ...createInitialReviewState("item-1", "2026-12-01T00:00:00.000Z"),
    ...overrides,
  };
}

test("scheduler handles all four ratings from new, learning, and relearning states", () => {
  const startingStates: Array<{
    label: string;
    state: VocabularyReviewState;
    expectedAgainState: "learning" | "relearning";
  }> = [
    {
      label: "new",
      state: makeState({ cardState: "new", easeFactor: 2.5, lapses: 0 }),
      expectedAgainState: "learning",
    },
    {
      label: "learning",
      state: makeState({
        cardState: "learning",
        easeFactor: 2.3,
        intervalDays: 0,
        repetitions: 0,
        lapses: 0,
      }),
      expectedAgainState: "learning",
    },
    {
      label: "relearning",
      state: makeState({
        cardState: "relearning",
        easeFactor: 2.1,
        intervalDays: 0,
        repetitions: 0,
        lapses: 2,
      }),
      expectedAgainState: "relearning",
    },
  ];

  for (const { label, state, expectedAgainState } of startingStates) {
    const again = scheduleNextReview(state, "again", NOW);
    assert.equal(again.cardState, expectedAgainState, `${label}+again state`);
    assert.equal(again.intervalDays, 0);
    assert.equal(again.dueAt, PLUS_10_MIN);
    assert.equal(again.repetitions, 0);
    assert.equal(again.easeFactor, state.easeFactor);
    assert.equal(again.lapses, state.lapses);
    assert.equal(again.lastReviewedAt, NOW.toISOString());

    const hard = scheduleNextReview(state, "hard", NOW);
    assert.equal(hard.cardState, "learning", `${label}+hard state`);
    assert.equal(hard.intervalDays, 1);
    assert.equal(hard.dueAt, PLUS_1_DAY);
    assert.equal(hard.repetitions, 0);
    assert.equal(hard.easeFactor, state.easeFactor);
    assert.equal(hard.lapses, state.lapses);

    const good = scheduleNextReview(state, "good", NOW);
    assert.equal(good.cardState, "review", `${label}+good state`);
    assert.equal(good.intervalDays, 1);
    assert.equal(good.dueAt, PLUS_1_DAY);
    assert.equal(good.repetitions, 1);
    assert.equal(good.easeFactor, state.easeFactor);
    assert.equal(good.lapses, state.lapses);

    const easy = scheduleNextReview(state, "easy", NOW);
    assert.equal(easy.cardState, "review", `${label}+easy state`);
    assert.equal(easy.intervalDays, 4);
    assert.equal(easy.dueAt, PLUS_4_DAYS);
    assert.equal(easy.repetitions, 1);
    assert.equal(easy.easeFactor, state.easeFactor);
    assert.equal(easy.lapses, state.lapses);
  }
});

test("scheduler handles all four ratings from review state including first-review 6-day rule, multipliers, and lapse recovery", () => {
  // First review card (repetitions === 1, intervalDays === 1)
  const firstReview = makeState({
    cardState: "review",
    easeFactor: 2.5,
    intervalDays: 1,
    repetitions: 1,
    lapses: 0,
  });

  // Review (rep=1) + Good -> 6 days
  const firstGood = scheduleNextReview(firstReview, "good", NOW);
  assert.equal(firstGood.cardState, "review");
  assert.equal(firstGood.intervalDays, 6);
  assert.equal(firstGood.dueAt, PLUS_6_DAYS);
  assert.equal(firstGood.repetitions, 2);
  assert.equal(firstGood.easeFactor, 2.5);
  assert.equal(firstGood.lapses, 0);

  // Review (rep=1) + Easy -> ceil(6 * 1.3) = 8 days, ease += 0.15
  const firstEasy = scheduleNextReview(firstReview, "easy", NOW);
  assert.equal(firstEasy.cardState, "review");
  assert.equal(firstEasy.intervalDays, 8);
  assert.equal(firstEasy.dueAt, PLUS_8_DAYS);
  assert.equal(firstEasy.repetitions, 2);
  assert.equal(firstEasy.easeFactor, 2.65);
  assert.equal(firstEasy.lapses, 0);

  // Review (rep=1) + Hard -> max(1 + 1, ceil(1 * 1.2)) = 2 days, ease -= 0.15
  const firstHard = scheduleNextReview(firstReview, "hard", NOW);
  assert.equal(firstHard.cardState, "review");
  assert.equal(firstHard.intervalDays, 2);
  assert.equal(firstHard.repetitions, 2);
  assert.equal(firstHard.easeFactor, 2.35);
  assert.equal(firstHard.lapses, 0);

  // Review + Again -> relearning, 10 min, reps=0, lapses+1, ease -= 0.20
  const lapsed = scheduleNextReview(firstReview, "again", NOW);
  assert.equal(lapsed.cardState, "relearning");
  assert.equal(lapsed.intervalDays, 0);
  assert.equal(lapsed.dueAt, PLUS_10_MIN);
  assert.equal(lapsed.repetitions, 0);
  assert.equal(lapsed.lapses, 1);
  assert.equal(lapsed.easeFactor, 2.3);

  // Subsequent Review (rep >= 2): Good uses pre-review easeFactor, Easy applies 1.3 to Good before adjusting ease
  const mature = makeState({
    cardState: "review",
    easeFactor: 2.5,
    intervalDays: 6,
    repetitions: 2,
    lapses: 0,
  });

  // 6 * 2.5 = 15
  const matureGood = scheduleNextReview(mature, "good", NOW);
  assert.equal(matureGood.intervalDays, 15);
  assert.equal(matureGood.repetitions, 3);
  assert.equal(matureGood.easeFactor, 2.5);

  // goodInterval = 15 (using pre-review 2.5, NOT 2.65), easy = ceil(15 * 1.3) = ceil(19.5) = 20
  const matureEasy = scheduleNextReview(mature, "easy", NOW);
  assert.equal(matureEasy.intervalDays, 20);
  assert.equal(matureEasy.repetitions, 3);
  assert.equal(matureEasy.easeFactor, 2.65);

  // Hard on interval 10: max(11, ceil(10 * 1.2)) = 12
  const matureHard = scheduleNextReview(
    makeState({
      cardState: "review",
      easeFactor: 2.2,
      intervalDays: 10,
      repetitions: 3,
      lapses: 0,
    }),
    "hard",
    NOW,
  );
  assert.equal(matureHard.intervalDays, 12);
  assert.equal(matureHard.repetitions, 4);
  assert.equal(matureHard.easeFactor, 2.05);

  // Verify exact arithmetic avoids IEEE-754 drift (15 * 2.2 = 33, not 34)
  const exactProduct = scheduleNextReview(
    makeState({
      cardState: "review",
      easeFactor: 2.2,
      intervalDays: 15,
      repetitions: 3,
      lapses: 0,
    }),
    "good",
    NOW,
  );
  assert.equal(exactProduct.intervalDays, 33);
});

test("scheduler enforces ease factor and interval boundaries and never mutates inputs", () => {
  // Lower ease bound 1.3
  const lowEase = makeState({
    cardState: "review",
    easeFactor: 1.35,
    intervalDays: 10,
    repetitions: 2,
    lapses: 1,
  });
  assert.equal(
    scheduleNextReview(lowEase, "again", NOW).easeFactor,
    MIN_EASE_FACTOR,
  );
  assert.equal(
    scheduleNextReview(lowEase, "hard", NOW).easeFactor,
    MIN_EASE_FACTOR,
  );

  // Upper ease bound 2.8 and interval cap 365
  const highCard = makeState({
    cardState: "review",
    easeFactor: 2.75,
    intervalDays: 250,
    repetitions: 5,
    lapses: 0,
  });
  const easyCapped = scheduleNextReview(highCard, "easy", NOW);
  assert.equal(easyCapped.easeFactor, MAX_EASE_FACTOR);
  assert.equal(easyCapped.intervalDays, MAX_REVIEW_INTERVAL_DAYS);
  assert.equal(
    easyCapped.dueAt,
    new Date(NOW.getTime() + 365 * 24 * 60 * 60 * 1000).toISOString(),
  );

  const hardCapped = scheduleNextReview(
    makeState({
      cardState: "review",
      easeFactor: 2.5,
      intervalDays: 365,
      repetitions: 8,
      lapses: 0,
    }),
    "hard",
    NOW,
  );
  assert.equal(hardCapped.intervalDays, MAX_REVIEW_INTERVAL_DAYS);

  // Immutability check on both state and Date
  const inputState = Object.freeze(makeState({ cardState: "new" }));
  const inputDate = new Date("2026-12-18T12:00:00.000Z");
  const originalMs = inputDate.getTime();
  const next = scheduleNextReview(inputState, "good", inputDate);
  assert.equal(inputDate.getTime(), originalMs);
  assert.equal(inputState.cardState, "new");
  assert.notEqual(next, inputState);

  // Invalid Date throws
  assert.throws(
    () => scheduleNextReview(inputState, "good", new Date("not-a-date")),
    RangeError,
  );
});
