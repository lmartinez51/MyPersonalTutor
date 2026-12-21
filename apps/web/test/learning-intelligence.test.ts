import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { LearningIntelligenceSnapshot } from "@mypersonaltutor/shared";
import {
  applyLearningIntelligenceLoaded,
  applyLearningIntelligenceLoadFailed,
  beginLearningIntelligenceLoad,
  buildLearningIntelligenceContextKey,
  buildLearningIntelligenceUrl,
  createInitialLearningIntelligenceState,
  formatLearningFocusHeading,
  formatLearningFocusMetricsSummary,
  formatRecommendationKindLabel,
  getLearningFocusEmptyStateMessage,
  LearningIntelligenceController,
  renderLearningFocusRecommendationsList,
  resetLearningIntelligenceForContext,
  type LearningIntelligenceFetchFn,
  type LearningIntelligenceHttpResponse,
  type LearningIntelligenceUiState,
  type MinimalDomDocument,
  type MinimalDomElement,
} from "../src/learning-intelligence.js";
import { DataResetEpoch } from "../src/local-data.js";
import { SessionAnalysisPoller } from "../src/session-analysis.js";

function makeSnapshot(
  overrides: Partial<LearningIntelligenceSnapshot> = {},
): LearningIntelligenceSnapshot {
  return {
    learnerId: "learner-1",
    learningPathId: "path-en",
    targetLanguage: "English",
    generatedAt: "2026-04-20T12:00:00.000Z",
    observations: {
      recurringErrors: [
        {
          id: "obs-err-1",
          kind: "recurring_error",
          title: "Present perfect vs simple past",
          description: "Mixes simple past with 'since' markers.",
          evidenceCount: 3,
          updatedAt: "2026-04-19T12:00:00.000Z",
        },
      ],
      demonstratedStrengths: [
        {
          id: "obs-str-1",
          kind: "demonstrated_strength",
          title: "Clear narrative sequencing",
          description: "Orders multi-step stories smoothly.",
          evidenceCount: 2,
          updatedAt: "2026-04-18T12:00:00.000Z",
        },
      ],
      learningStrategies: [
        {
          id: "obs-strat-1",
          kind: "learning_strategy",
          title: "Contrastive pair prompts",
          description: "Learns quickly from short side-by-side contrasts.",
          evidenceCount: 1,
          updatedAt: "2026-04-17T12:00:00.000Z",
        },
      ],
    },
    vocabulary: {
      activeCount: 5,
      dueCount: 2,
      cardStates: {
        new: 1,
        learning: 1,
        review: 2,
        relearning: 1,
      },
      recentReviews: {
        windowDays: 30,
        total: 6,
        ratings: {
          again: 2,
          hard: 1,
          good: 2,
          easy: 1,
        },
        difficultCount: 3,
        difficultRatio: 0.5,
      },
    },
    dueVocabularySample: [
      {
        id: "vocab-1",
        term: "hit the nail on the head",
        meaning: "dar en el clavo",
        partOfSpeech: "phrase",
        cardState: "relearning",
        lapses: 2,
        dueAt: "2026-04-20T10:00:00.000Z",
        recentDifficultCount: 2,
      },
    ],
    recommendations: [
      {
        id: "rec-err-1",
        kind: "recurring_error_practice",
        title: "Practice: Present perfect vs simple past",
        rationale:
          "Active recurring error supported by 3 sessions: Mixes simple past with 'since' markers.",
      },
      {
        id: "rec-vocab-1",
        kind: "vocabulary_recall",
        title: "Review 2 due English vocabulary items",
        rationale:
          "Recent reviews show elevated recall difficulty (3 of 6 rated Again or Hard in the last 30 days). Start with: hit the nail on the head.",
      },
    ],
    ...overrides,
  };
}

function makeEmptySnapshot(
  learnerId = "learner-1",
  learningPathId = "path-en",
  targetLanguage = "English",
): LearningIntelligenceSnapshot {
  return {
    learnerId,
    learningPathId,
    targetLanguage,
    generatedAt: "2026-04-20T12:00:00.000Z",
    observations: {
      recurringErrors: [],
      demonstratedStrengths: [],
      learningStrategies: [],
    },
    vocabulary: {
      activeCount: 0,
      dueCount: 0,
      cardStates: { new: 0, learning: 0, review: 0, relearning: 0 },
      recentReviews: {
        windowDays: 30,
        total: 0,
        ratings: { again: 0, hard: 0, good: 0, easy: 0 },
        difficultCount: 0,
        difficultRatio: null,
      },
    },
    dueVocabularySample: [],
    recommendations: [],
  };
}

function makeHttpResponse(
  status: number,
  body: unknown,
): LearningIntelligenceHttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class FakeElement implements MinimalDomElement<FakeElement> {
  readonly tagName: string;
  className = "";
  textContent: string | null = null;
  children: FakeElement[] = [];

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  append(...nodes: FakeElement[]): void {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.children = [...nodes];
  }
}

function createFakeDocument(): MinimalDomDocument<FakeElement> {
  return {
    createElement(tagName: string): FakeElement {
      return new FakeElement(tagName);
    },
  };
}

test("learning-intelligence pure helpers format headings, kind labels, metrics summaries, URLs, and empty states", () => {
  assert.equal(
    buildLearningIntelligenceUrl("learner-1", "path-en"),
    "/api/learners/learner-1/paths/path-en/learning-intelligence",
  );
  assert.equal(
    buildLearningIntelligenceContextKey("learner-1", "path-en"),
    "learner-1:path-en",
  );
  assert.equal(buildLearningIntelligenceContextKey(null, "path-en"), null);
  assert.equal(formatLearningFocusHeading("English"), "Learning Focus — English");
  assert.equal(formatLearningFocusHeading(null), "Learning Focus");
  assert.equal(
    formatRecommendationKindLabel("recurring_error_practice"),
    "Recurring Error",
  );
  assert.equal(
    formatRecommendationKindLabel("vocabulary_recall"),
    "Vocabulary Recall",
  );
  assert.equal(
    formatRecommendationKindLabel("strength_extension"),
    "Strength Extension",
  );

  const summary = formatLearningFocusMetricsSummary(makeSnapshot());
  assert.equal(
    summary,
    "2 due vocabulary · 6 reviews (30d) · 3 active observations",
  );
  assert.equal(
    formatLearningFocusMetricsSummary(makeEmptySnapshot()),
    null,
  );

  assert.match(
    getLearningFocusEmptyStateMessage(
      createInitialLearningIntelligenceState(),
      null,
    ),
    /Select a learner and learning path/,
  );
  assert.match(
    getLearningFocusEmptyStateMessage(
      { isLoading: true, snapshot: null, error: null },
      "Portuguese",
    ),
    /Loading Portuguese learning focus/,
  );
  assert.match(
    getLearningFocusEmptyStateMessage(
      { isLoading: false, snapshot: makeEmptySnapshot(), error: null },
      "Portuguese",
    ),
    /No targeted practice focus for Portuguese yet/,
  );
});

test("LearningIntelligenceController loads recommendations and handles empty snapshots and HTTP/network errors safely", async () => {
  const epoch = new DataResetEpoch();
  const states: LearningIntelligenceUiState[] = [];
  let mode: "populated" | "empty" | "http-error" | "network-error" =
    "populated";

  const fetchFn: LearningIntelligenceFetchFn = async (url) => {
    assert.equal(
      url,
      "/api/learners/learner-1/paths/path-en/learning-intelligence",
    );
    if (mode === "populated") {
      return makeHttpResponse(200, { data: makeSnapshot() });
    }
    if (mode === "empty") {
      return makeHttpResponse(200, { data: makeEmptySnapshot() });
    }
    if (mode === "http-error") {
      return makeHttpResponse(500, {
        error: {
          code: "INTERNAL_ERROR",
          message: "Database temporarily unavailable.",
        },
      });
    }
    throw new Error("Network offline");
  };

  const controller = new LearningIntelligenceController({
    fetchFn,
    dataResetEpoch: epoch,
    onStateChange: (state) => states.push(state),
  });

  await controller.syncAndLoad("learner-1", "path-en");
  assert.equal(controller.getState().isLoading, false);
  assert.equal(controller.getState().error, null);
  assert.equal(controller.getState().snapshot?.recommendations.length, 2);

  mode = "empty";
  await controller.loadForContext("learner-1", "path-en");
  assert.equal(controller.getState().isLoading, false);
  assert.equal(controller.getState().snapshot?.recommendations.length, 0);

  mode = "http-error";
  await controller.loadForContext("learner-1", "path-en");
  assert.equal(controller.getState().isLoading, false);
  assert.equal(
    controller.getState().error,
    "Database temporarily unavailable.",
  );

  // Switch to another path where network fails -> must clear prior snapshot first
  mode = "network-error";
  const ptController = new LearningIntelligenceController({
    fetchFn: async () => {
      throw new Error("Network offline");
    },
    dataResetEpoch: epoch,
    onStateChange: () => {},
  });
  await ptController.syncAndLoad("learner-1", "path-pt");
  assert.equal(ptController.getState().isLoading, false);
  assert.equal(ptController.getState().snapshot, null);
  assert.equal(ptController.getState().error, "Network offline");
});

test("rapid path switching rejects stale out-of-order responses and mismatched snapshot contexts", async () => {
  const epoch = new DataResetEpoch();
  const enDeferred = createDeferred<LearningIntelligenceHttpResponse>();
  const ptDeferred = createDeferred<LearningIntelligenceHttpResponse>();
  const requestedUrls: string[] = [];

  const controller = new LearningIntelligenceController({
    fetchFn: async (url) => {
      requestedUrls.push(url);
      if (url.includes("/paths/path-en/")) {
        return enDeferred.promise;
      }
      return ptDeferred.promise;
    },
    dataResetEpoch: epoch,
    onStateChange: () => {},
  });

  const enPromise = controller.syncAndLoad("learner-1", "path-en");
  const ptPromise = controller.syncAndLoad("learner-1", "path-pt");

  // Portuguese resolves first
  ptDeferred.resolve(
    makeHttpResponse(200, {
      data: makeSnapshot({
        learningPathId: "path-pt",
        targetLanguage: "Portuguese",
        recommendations: [
          {
            id: "rec-pt-1",
            kind: "vocabulary_recall",
            title: "Review 1 due Portuguese vocabulary item",
            rationale: "Start with: saudade.",
          },
        ],
      }),
    }),
  );
  await ptPromise;
  assert.equal(controller.getState().snapshot?.learningPathId, "path-pt");
  assert.equal(controller.getState().snapshot?.targetLanguage, "Portuguese");

  // Delayed English response resolves afterward -> must be discarded
  enDeferred.resolve(makeHttpResponse(200, { data: makeSnapshot() }));
  await enPromise;
  assert.equal(controller.getState().contextKey, "learner-1:path-pt");
  assert.equal(controller.getState().snapshot?.learningPathId, "path-pt");
  assert.equal(controller.getState().snapshot?.targetLanguage, "Portuguese");
  assert.equal(requestedUrls.length, 2);

  // Also test pure guard rejecting mismatched snapshot learningPathId
  const started = beginLearningIntelligenceLoad(
    createInitialLearningIntelligenceState(),
    "learner-1:path-pt",
  );
  const rejected = applyLearningIntelligenceLoaded(
    started.nextState,
    makeSnapshot({ learningPathId: "path-en" }),
    started.guard,
  );
  assert.equal(rejected.snapshot, null);
  assert.equal(rejected.isLoading, true);

  // Failed stale guard must also be ignored
  const afterReset = resetLearningIntelligenceForContext(
    started.nextState,
    "learner-2:path-es",
  );
  const ignoredErr = applyLearningIntelligenceLoadFailed(
    afterReset,
    "Stale error",
    started.guard,
  );
  assert.equal(ignoredErr.error, null);
});

test("post-deletion reset immediately clears Learning Focus and discards in-flight responses from before deletion", async () => {
  const epoch = new DataResetEpoch();
  const deferred = createDeferred<LearningIntelligenceHttpResponse>();

  const controller = new LearningIntelligenceController({
    fetchFn: async () => deferred.promise,
    dataResetEpoch: epoch,
    onStateChange: () => {},
  });

  const loadPromise = controller.syncAndLoad("learner-1", "path-en");
  assert.equal(controller.getState().isLoading, true);

  // Simulate DELETE /api/data completing and resetting client memory
  epoch.advance();
  controller.resetForContext(null, null);
  assert.equal(controller.getState().contextKey, null);
  assert.equal(controller.getState().snapshot, null);
  assert.equal(controller.getState().isLoading, false);
  assert.equal(controller.getState().error, null);

  // Stale response resolves after deletion -> must NOT repopulate state
  deferred.resolve(makeHttpResponse(200, { data: makeSnapshot() }));
  await loadPromise;
  assert.equal(controller.getState().contextKey, null);
  assert.equal(controller.getState().snapshot, null);
  assert.equal(controller.getState().isLoading, false);
});

test("SessionAnalysisPoller completion triggers Learning Focus refresh only for the matching active learner/path", async () => {
  const epoch = new DataResetEpoch();
  let activeLearnerId: string | null = "learner-1";
  let activePathId: string | null = "path-en";
  let intelligenceLoadCount = 0;

  const controller = new LearningIntelligenceController({
    fetchFn: async (url) => {
      intelligenceLoadCount += 1;
      const isPt = url.includes("path-pt");
      return makeHttpResponse(200, {
        data: makeSnapshot({
          learningPathId: isPt ? "path-pt" : "path-en",
          targetLanguage: isPt ? "Portuguese" : "English",
        }),
      });
    },
    dataResetEpoch: epoch,
    onStateChange: () => {},
  });

  let scheduledTick: (() => void) | null = null;
  let nextTimerId = 1;
  const poller = new SessionAnalysisPoller<number>({
    intervalMs: 1000,
    maxPolls: 3,
    setIntervalFn: (cb) => {
      scheduledTick = cb;
      return nextTimerId++;
    },
    clearIntervalFn: () => {
      scheduledTick = null;
    },
    fetchJobStatus: async (sessionId) => ({
      id: "job-1",
      sessionId,
      learnerId: "learner-1",
      learningPathId: "path-en",
      status: "completed",
      attemptCount: 1,
      lastError: null,
      createdAt: "2026-04-20T12:00:00.000Z",
      updatedAt: "2026-04-20T12:00:00.000Z",
      completedAt: "2026-04-20T12:00:00.000Z",
    }),
    onStatusChange: () => {},
    onCompleted: (contextKey) => {
      const activeKey = buildLearningIntelligenceContextKey(
        activeLearnerId,
        activePathId,
      );
      if (activeKey && activeKey === contextKey) {
        void controller.loadForContext(activeLearnerId, activePathId);
      }
    },
  });

  // Case 1: Matching active path -> refreshes Learning Focus on completion
  poller.resetForContext("learner-1:path-en");
  poller.track(
    {
      id: "job-1",
      sessionId: "session-1",
      learnerId: "learner-1",
      learningPathId: "path-en",
      status: "pending",
      attemptCount: 0,
      lastError: null,
      createdAt: "2026-04-20T12:00:00.000Z",
      updatedAt: "2026-04-20T12:00:00.000Z",
      completedAt: null,
    },
    "learner-1:path-en",
  );
  assert.ok(scheduledTick);
  scheduledTick();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(intelligenceLoadCount, 1);
  assert.equal(controller.getState().snapshot?.learningPathId, "path-en");

  // Case 2: Learner switched to Portuguese -> English job ignored
  activePathId = "path-pt";
  poller.resetForContext("learner-1:path-pt");
  poller.track(
    {
      id: "job-2",
      sessionId: "session-2",
      learnerId: "learner-1",
      learningPathId: "path-en",
      status: "completed",
      attemptCount: 1,
      lastError: null,
      createdAt: "2026-04-20T12:00:00.000Z",
      updatedAt: "2026-04-20T12:00:00.000Z",
      completedAt: "2026-04-20T12:00:00.000Z",
    },
    "learner-1:path-en",
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(intelligenceLoadCount, 1);

  poller.stop();
});

test("renderLearningFocusRecommendationsList uses textContent only and safely renders script-like recommendation text", () => {
  const doc = createFakeDocument();
  const listEl = new FakeElement("ul");
  const maliciousTitle = '<img src=x onerror=alert("xss")> & <script>evil()</script>';
  const maliciousRationale = 'Use "<b>tags</b>" safely without HTML injection.';

  renderLearningFocusRecommendationsList(
    doc,
    listEl,
    makeSnapshot({
      recommendations: [
        {
          id: "rec-xss-1",
          kind: "recurring_error_practice",
          title: maliciousTitle,
          rationale: maliciousRationale,
        },
      ],
    }),
  );

  assert.equal(listEl.children.length, 1);
  const li = listEl.children[0]!;
  assert.equal(li.className, "learning-focus-item");
  const header = li.children[0]!;
  const badge = header.children[0]!;
  const titleEl = header.children[1]!;
  const rationaleEl = li.children[1]!;
  assert.equal(badge.textContent, "Recurring Error");
  assert.equal(titleEl.textContent, maliciousTitle);
  assert.equal(rationaleEl.textContent, maliciousRationale);
});

test("apps/web/index.html and apps/web/src/main.ts wire Learning Focus cleanly without acquiring mutation leases for reads", () => {
  const webRoot = join(import.meta.dirname, "..");
  const html = readFileSync(join(webRoot, "index.html"), "utf8");
  const mainTs = readFileSync(join(webRoot, "src", "main.ts"), "utf8");
  const moduleTs = readFileSync(
    join(webRoot, "src", "learning-intelligence.ts"),
    "utf8",
  );

  assert.ok(html.includes('id="learningFocusSection"'));
  assert.ok(html.includes('id="learningFocusHeading"'));
  assert.ok(html.includes('id="learningFocusPathBadge"'));
  assert.ok(html.includes('id="learningFocusMetrics"'));
  assert.ok(html.includes('id="learningFocusErrorBanner"'));
  assert.ok(html.includes('id="learningFocusEmptyState"'));
  assert.ok(html.includes('id="learningFocusList"'));

  // No HTML string sinks in Learning Focus module
  assert.equal(moduleTs.includes("innerHTML"), false);
  assert.equal(moduleTs.includes("outerHTML"), false);
  assert.equal(moduleTs.includes("insertAdjacentHTML"), false);

  // Wired in main.ts for context switches, mutations, analysis completion, and reset
  assert.ok(mainTs.includes("learningIntelligenceController"));
  assert.ok(
    mainTs.includes("learningIntelligenceController.resetForContext(null, null)"),
  );
  assert.ok(
    mainTs.includes("syncLearningIntelligenceContextAndReload()"),
  );
  assert.ok(
    mainTs.includes("loadLearningIntelligenceForActivePath()"),
  );
});
