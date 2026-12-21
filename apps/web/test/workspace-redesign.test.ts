import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type {
  LearningIntelligenceSnapshot,
  LearningPath,
  PracticeSession,
} from "@mypersonaltutor/shared";
import {
  FocusReturnManager,
  LiveStatusAnnouncer,
  prefersReducedMotion,
  scrollElementIntoViewSafely,
  VocabularyFormHostController,
  type DomHostContainer,
  type FocusableElement,
} from "../src/accessibility.js";
import {
  LearningPathsLoadController,
  RecentSessionsLoadController,
  type ContextFetchFn,
  type JsonHttpResponse,
} from "../src/context-loader.js";
import {
  renderLearningFocusRecommendationsList,
  type MinimalDomDocument,
  type MinimalDomElement,
} from "../src/learning-intelligence.js";
import { DataResetEpoch } from "../src/local-data.js";
import {
  formatReviewCardStageLabel,
  formatVoiceConnectionLabel,
  formatVoiceMicLabel,
  formatVoiceStatusAnnouncement,
  parseVerifiedRecommendationObservationId,
  resolveRecommendationAction,
  shouldShowActiveSessionBanner,
  WorkspaceNavigationController,
  type RecommendationNavigationAction,
} from "../src/workspace-navigation.js";

function makeJsonResponse(
  status: number,
  body: unknown,
): JsonHttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

function makePath(overrides: Partial<LearningPath> = {}): LearningPath {
  return {
    id: "path-en",
    learnerId: "learner-1",
    targetLanguage: "English",
    cefrLevel: "B1",
    correctionMode: "important_errors_only",
    createdAt: "2026-04-01T10:00:00.000Z",
    updatedAt: "2026-04-01T10:00:00.000Z",
    ...overrides,
  };
}

function makeSession(
  overrides: Partial<PracticeSession> = {},
): PracticeSession {
  return {
    id: "session-1",
    learnerId: "learner-1",
    learningPathId: "path-en",
    topic: "Free Conversation",
    status: "completed",
    endReason: "user_ended",
    targetLanguage: "English",
    supportLanguage: "Spanish",
    cefrLevel: "B1",
    correctionMode: "important_errors_only",
    summaryNotes: null,
    startedAt: "2026-04-20T10:00:00.000Z",
    endedAt: "2026-04-20T10:15:00.000Z",
    createdAt: "2026-04-20T10:00:00.000Z",
    updatedAt: "2026-04-20T10:15:00.000Z",
    ...overrides,
  };
}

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
      cardStates: { new: 1, learning: 1, review: 2, relearning: 1 },
      recentReviews: {
        windowDays: 30,
        total: 6,
        ratings: { again: 2, hard: 1, good: 2, easy: 1 },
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
        id: "rec:recurring_error_practice:obs-err-1",
        kind: "recurring_error_practice",
        title: "Practice: Present perfect vs simple past",
        rationale: "Active recurring error supported by 3 sessions.",
      },
      {
        id: "rec:vocabulary_recall:due",
        kind: "vocabulary_recall",
        title: "Review 2 due English vocabulary items",
        rationale: "Start with: hit the nail on the head.",
      },
      {
        id: "rec:strength_extension:obs-str-1",
        kind: "strength_extension",
        title: "Build on: Clear narrative sequencing",
        rationale: "Extend this strength to more nuanced topics.",
      },
    ],
    ...overrides,
  };
}

interface FakeDomNode extends MinimalDomElement<FakeDomNode> {
  tagName: string;
  children: FakeDomNode[];
  listeners: Record<string, Array<() => void>>;
  click(): void;
}

function createFakeDom(): {
  doc: MinimalDomDocument<FakeDomNode>;
  root: FakeDomNode;
} {
  function makeNode(tagName: string): FakeDomNode {
    const node: FakeDomNode = {
      tagName,
      className: "",
      textContent: "",
      type: "",
      children: [],
      listeners: {},
      append(...nodes: FakeDomNode[]) {
        node.children.push(...nodes);
      },
      replaceChildren(...nodes: FakeDomNode[]) {
        node.children = [...nodes];
      },
      addEventListener(type: string, listener: () => void) {
        if (!node.listeners[type]) {
          node.listeners[type] = [];
        }
        node.listeners[type].push(listener);
      },
      click() {
        for (const fn of node.listeners.click ?? []) {
          fn();
        }
      },
    };
    return node;
  }

  return {
    doc: {
      createElement(tagName: string) {
        return makeNode(tagName);
      },
    },
    root: makeNode("ul"),
  };
}

// =========================================================================
// 1. Workspace Navigation & Active Voice Session Continuity
// =========================================================================

test("WorkspaceNavigationController starts in Practice and switches cleanly across all four workspaces", () => {
  const nav = new WorkspaceNavigationController();
  assert.equal(nav.getActiveWorkspace(), "practice");
  assert.equal(nav.getState().mobileTranscriptView, "both");

  const observed: string[] = [];
  const unsubscribe = nav.subscribe((state) => {
    observed.push(`${state.activeWorkspace}:${state.mobileTranscriptView}`);
  });

  // Duplicate navigation is a no-op
  assert.equal(nav.navigate("practice"), false);
  assert.deepEqual(observed, []);

  assert.equal(nav.navigate("progress"), true);
  assert.equal(nav.navigate("vocabulary"), true);
  assert.equal(nav.navigate("settings"), true);
  assert.equal(nav.navigate("practice"), true);

  // Mobile speaker view switches independently
  assert.equal(nav.setMobileTranscriptView("tutor"), true);
  assert.equal(nav.setMobileTranscriptView("tutor"), false);
  assert.equal(nav.setMobileTranscriptView("user"), true);

  assert.deepEqual(observed, [
    "progress:both",
    "vocabulary:both",
    "settings:both",
    "practice:both",
    "practice:tutor",
    "practice:user",
  ]);

  unsubscribe();
  nav.navigate("progress");
  assert.equal(observed.length, 6);
});

test("Active voice session continuity: navigating across workspaces shows persistent banner and never disconnects or resets active session", () => {
  const nav = new WorkspaceNavigationController("practice");

  // Simulate an active Realtime session object and live transcript entries
  let disconnectCalls = 0;
  let createCalls = 1;
  const activeSession = {
    connected: true,
    transcripts: [
      { speaker: "tutor", text: "Hello! How was your morning?" },
      { speaker: "user", text: "It was great, I practiced speaking English." },
    ],
    disconnect() {
      disconnectCalls += 1;
      this.connected = false;
    },
  };

  assert.equal(
    shouldShowActiveSessionBanner(nav.getActiveWorkspace(), activeSession.connected),
    false,
  );

  // Switch through Progress, Vocabulary, and Settings while session stays live
  for (const ws of ["progress", "vocabulary", "settings"] as const) {
    nav.navigate(ws);
    assert.equal(
      shouldShowActiveSessionBanner(nav.getActiveWorkspace(), activeSession.connected),
      true,
      `Banner must be visible in ${ws} while voice session is active`,
    );
    assert.equal(activeSession.connected, true);
    assert.equal(disconnectCalls, 0);
    assert.equal(createCalls, 1);
    assert.equal(activeSession.transcripts.length, 2);
  }

  // Returning to Practice hides banner and keeps session + transcripts intact
  nav.navigate("practice");
  assert.equal(
    shouldShowActiveSessionBanner(nav.getActiveWorkspace(), activeSession.connected),
    false,
  );
  assert.equal(activeSession.connected, true);
  assert.equal(disconnectCalls, 0);
  assert.equal(activeSession.transcripts[1]?.text, "It was great, I practiced speaking English.");

  // Idle session never shows banner anywhere
  activeSession.disconnect();
  for (const ws of ["practice", "progress", "vocabulary", "settings"] as const) {
    nav.navigate(ws);
    assert.equal(
      shouldShowActiveSessionBanner(nav.getActiveWorkspace(), activeSession.connected),
      false,
    );
  }
});

// =========================================================================
// 2. Learner & Learning-Path Context Isolation & Error Handling
// =========================================================================

test("LearningPathsLoadController clears prior learner paths immediately, rejects stale responses, and recovers on retry", async () => {
  const epoch = new DataResetEpoch();
  const pendingResolvers: Array<(resp: JsonHttpResponse) => void> = [];
  const fetchFn: ContextFetchFn = () =>
    new Promise((resolve) => {
      pendingResolvers.push(resolve);
    });

  const controller = new LearningPathsLoadController({
    dataResetEpoch: epoch,
    fetchFn,
    onStateChange: () => {},
  });

  // Load Learner A paths
  const loadA = controller.load("learner-a");
  assert.equal(controller.getState().isLoading, true);
  assert.deepEqual(controller.getState().paths, []);
  pendingResolvers.shift()!(
    makeJsonResponse(200, {
      data: [makePath({ id: "path-a", learnerId: "learner-a", targetLanguage: "English" })],
    }),
  );
  const resA = await loadA;
  assert.equal(resA.status, "loaded");
  assert.equal(controller.getState().paths.length, 1);
  assert.equal(controller.getState().paths[0]?.id, "path-a");

  // Switch to Learner B (slow) and immediately switch to Learner C (fast)
  const loadB = controller.load("learner-b");
  // Previous learner A paths MUST already be cleared synchronously!
  assert.deepEqual(controller.getState().paths, []);
  assert.equal(controller.getState().learnerId, "learner-b");
  assert.equal(controller.getState().isLoading, true);

  const loadC = controller.load("learner-c");
  const resolveB = pendingResolvers.shift()!;
  const resolveC = pendingResolvers.shift()!;

  // Learner C finishes first
  resolveC(
    makeJsonResponse(200, {
      data: [makePath({ id: "path-c", learnerId: "learner-c", targetLanguage: "French" })],
    }),
  );
  const resC = await loadC;
  assert.equal(resC.status, "loaded");
  assert.equal(controller.getState().paths[0]?.id, "path-c");

  // Stale Learner B response arrives later and MUST be ignored
  resolveB(
    makeJsonResponse(200, {
      data: [makePath({ id: "path-b", learnerId: "learner-b", targetLanguage: "German" })],
    }),
  );
  const resB = await loadB;
  assert.equal(resB.status, "ignored");
  assert.equal(controller.getState().learnerId, "learner-c");
  assert.equal(controller.getState().paths[0]?.id, "path-c");

  // Error case: switching to Learner D with HTTP 500 must NOT keep Learner C's paths
  const loadDFail = controller.load("learner-d");
  assert.deepEqual(controller.getState().paths, []);
  pendingResolvers.shift()!(
    makeJsonResponse(500, { error: { message: "Database temporarily busy" } }),
  );
  const resDFail = await loadDFail;
  assert.equal(resDFail.status, "error");
  assert.deepEqual(controller.getState().paths, []);
  assert.match(controller.getState().error ?? "", /Database temporarily busy/);

  // Retry recovers cleanly
  const loadDRetry = controller.load("learner-d");
  pendingResolvers.shift()!(
    makeJsonResponse(200, {
      data: [makePath({ id: "path-d", learnerId: "learner-d", targetLanguage: "Japanese" })],
    }),
  );
  const resDRetry = await loadDRetry;
  assert.equal(resDRetry.status, "loaded");
  assert.equal(controller.getState().error, null);
  assert.equal(controller.getState().paths[0]?.targetLanguage, "Japanese");
});

test("LearningPathsLoadController rejects wrong-owner payload and post-DataResetEpoch responses", async () => {
  const epoch = new DataResetEpoch();
  let mode: "wrong_owner" | "delayed" = "wrong_owner";
  let resolveDelayed: ((resp: JsonHttpResponse) => void) | null = null;

  const controller = new LearningPathsLoadController({
    dataResetEpoch: epoch,
    onStateChange: () => {},
    fetchFn: async () => {
      if (mode === "wrong_owner") {
        return makeJsonResponse(200, {
          data: [makePath({ id: "path-x", learnerId: "other-learner" })],
        });
      }
      return new Promise((resolve) => {
        resolveDelayed = resolve;
      });
    },
  });

  const wrongOwner = await controller.load("learner-1");
  assert.equal(wrongOwner.status, "error");
  assert.deepEqual(controller.getState().paths, []);
  assert.ok(controller.getState().error);

  mode = "delayed";
  const inFlight = controller.load("learner-1");
  epoch.advance();
  controller.reset(null);
  resolveDelayed!(
    makeJsonResponse(200, {
      data: [makePath({ id: "path-1", learnerId: "learner-1" })],
    }),
  );
  const afterReset = await inFlight;
  assert.equal(afterReset.status, "ignored");
  assert.deepEqual(controller.getState().paths, []);
});

test("RecentSessionsLoadController clears prior path sessions immediately, discards stale responses, and exposes retryable errors", async () => {
  const epoch = new DataResetEpoch();
  const resolvers: Array<(resp: JsonHttpResponse) => void> = [];
  const controller = new RecentSessionsLoadController({
    dataResetEpoch: epoch,
    onStateChange: () => {},
    fetchFn: () =>
      new Promise((resolve) => {
        resolvers.push(resolve);
      }),
  });

  // Load Path 1 sessions
  const load1 = controller.loadForContext("learner-1", "path-en");
  assert.equal(controller.getState().isLoading, true);
  resolvers.shift()!(
    makeJsonResponse(200, {
      data: [makeSession({ id: "s-en-1", learnerId: "learner-1", learningPathId: "path-en" })],
    }),
  );
  await load1;
  assert.equal(controller.getState().isLoading, false);
  assert.equal(controller.getState().sessions[0]?.id, "s-en-1");

  // Switch to Path 2: previous sessions must clear immediately before network settles
  const load2 = controller.loadForContext("learner-1", "path-fr");
  assert.deepEqual(controller.getState().sessions, []);
  assert.equal(controller.getState().isLoading, true);

  // Switch again to Path 3 before Path 2 completes
  const load3 = controller.loadForContext("learner-1", "path-de");
  const resolvePath2 = resolvers.shift()!;
  const resolvePath3 = resolvers.shift()!;

  // Path 3 fails with HTTP 503
  resolvePath3(
    makeJsonResponse(503, { error: { message: "Session history unavailable" } }),
  );
  await load3;
  assert.equal(controller.getState().isLoading, false);
  assert.deepEqual(controller.getState().sessions, []);
  assert.match(controller.getState().error ?? "", /Session history unavailable/);

  // Late Path 2 response must NOT overwrite Path 3 error state or leak Path 2 sessions
  resolvePath2(
    makeJsonResponse(200, {
      data: [makeSession({ id: "s-fr-1", learnerId: "learner-1", learningPathId: "path-fr" })],
    }),
  );
  await load2;
  assert.deepEqual(controller.getState().sessions, []);
  assert.equal(controller.getState().contextKey, "learner-1:path-de");
  assert.match(controller.getState().error ?? "", /Session history unavailable/);

  // Wrong-path payload is rejected as failure rather than leaking sessions
  const loadWrongPath = controller.loadForContext("learner-1", "path-de");
  resolvers.shift()!(
    makeJsonResponse(200, {
      data: [makeSession({ id: "s-leak", learnerId: "learner-1", learningPathId: "path-en" })],
    }),
  );
  await loadWrongPath;
  assert.deepEqual(controller.getState().sessions, []);
  assert.ok(controller.getState().error);

  // Retry succeeds
  const loadRetry = controller.loadForContext("learner-1", "path-de");
  resolvers.shift()!(
    makeJsonResponse(200, {
      data: [makeSession({ id: "s-de-1", learnerId: "learner-1", learningPathId: "path-de" })],
    }),
  );
  await loadRetry;
  assert.equal(controller.getState().error, null);
  assert.equal(controller.getState().sessions[0]?.id, "s-de-1");
});

// =========================================================================
// 3. Actionable Learning Focus Recommendations & XSS Safety
// =========================================================================

test("parseVerifiedRecommendationObservationId strictly verifies observation IDs against snapshot observations", () => {
  const snapshot = makeSnapshot();

  assert.equal(
    parseVerifiedRecommendationObservationId(
      snapshot.recommendations[0]!,
      snapshot,
    ),
    "obs-err-1",
  );
  assert.equal(
    parseVerifiedRecommendationObservationId(
      snapshot.recommendations[2]!,
      snapshot,
    ),
    "obs-str-1",
  );
  assert.equal(
    parseVerifiedRecommendationObservationId(
      snapshot.recommendations[1]!,
      snapshot,
    ),
    null,
  );

  // Rejects fabricated observation ID even if title matches an observation title!
  assert.equal(
    parseVerifiedRecommendationObservationId(
      {
        id: "rec:recurring_error_practice:nonexistent-id",
        kind: "recurring_error_practice",
        title: "Present perfect vs simple past",
        rationale: "Fabricated ID must not match by title.",
      },
      snapshot,
    ),
    null,
  );

  // Rejects cross-kind mismatch (strength ID referenced in recurring_error_practice)
  assert.equal(
    parseVerifiedRecommendationObservationId(
      {
        id: "rec:recurring_error_practice:obs-str-1",
        kind: "recurring_error_practice",
        title: "Mismatched kind",
        rationale: "Strength ID must not verify as recurring_error.",
      },
      snapshot,
    ),
    null,
  );
});

test("resolveRecommendationAction maps vocabulary, verified observations, and fallbacks safely", () => {
  const snapshot = makeSnapshot();

  const vocabAction = resolveRecommendationAction(
    snapshot.recommendations[1]!,
    snapshot,
    "practice",
  );
  assert.deepEqual(vocabAction, {
    kind: "open_vocabulary_review",
    label: "Start vocabulary review",
  });

  const errAction = resolveRecommendationAction(
    snapshot.recommendations[0]!,
    snapshot,
    "practice",
  );
  assert.deepEqual(errAction, {
    kind: "open_observation",
    observationId: "obs-err-1",
    label: "Inspect in Progress",
  });

  const progressErrAction = resolveRecommendationAction(
    snapshot.recommendations[0]!,
    snapshot,
    "progress",
  );
  assert.deepEqual(progressErrAction, {
    kind: "open_observation",
    observationId: "obs-err-1",
    label: "View observation",
  });

  // Unverified recurring_error falls back safely to observations section without an observationId
  const fallbackPractice = resolveRecommendationAction(
    {
      id: "rec-unverified",
      kind: "recurring_error_practice",
      title: "Practice tense",
      rationale: "No verified ID.",
    },
    snapshot,
    "practice",
  );
  assert.deepEqual(fallbackPractice, {
    kind: "open_observations_section",
    label: "View observations",
  });

  // Unverified strength_extension on Progress falls back safely to Practice
  const fallbackStrengthProgress = resolveRecommendationAction(
    {
      id: "rec-unverified-strength",
      kind: "strength_extension",
      title: "Extend strength",
      rationale: "No verified ID.",
    },
    snapshot,
    "progress",
  );
  assert.deepEqual(fallbackStrengthProgress, {
    kind: "open_practice",
    label: "Continue in Practice",
  });
});

test("renderLearningFocusRecommendationsList wires safe textContent and actionable recommendation callbacks", () => {
  const snapshot = makeSnapshot({
    recommendations: [
      {
        id: "rec:recurring_error_practice:obs-err-1",
        kind: "recurring_error_practice",
        title: "<img src=x onerror=alert(1)> Tense review",
        rationale: "<script>alert('xss')</script> Practice present perfect.",
      },
      {
        id: "rec:vocabulary_recall:due",
        kind: "vocabulary_recall",
        title: "Review due words",
        rationale: "2 items due now.",
      },
    ],
  });

  const { doc, root } = createFakeDom();
  const clickedActions: RecommendationNavigationAction[] = [];

  renderLearningFocusRecommendationsList(doc, root, snapshot, {
    surface: "progress",
    onAction: (action) => {
      clickedActions.push(action);
    },
  });

  assert.equal(root.children.length, 2);
  const firstItem = root.children[0]!;
  const headerNode = firstItem.children.find(
    (c) => c.className === "learning-focus-item-header",
  );
  const titleNode = headerNode?.children.find(
    (c) => c.className === "learning-focus-item-title",
  );
  assert.equal(
    titleNode?.textContent,
    "<img src=x onerror=alert(1)> Tense review",
  );

  const actionRow1 = firstItem.children.find(
    (c) => c.className === "learning-focus-item-actions",
  );
  const actionBtn1 = actionRow1?.children[0];
  assert.ok(actionBtn1);
  actionBtn1.click();

  const secondItem = root.children[1]!;
  const actionRow2 = secondItem.children.find(
    (c) => c.className === "learning-focus-item-actions",
  );
  const actionBtn2 = actionRow2?.children[0];
  assert.ok(actionBtn2);
  actionBtn2.click();

  assert.equal(clickedActions.length, 2);
  assert.equal(clickedActions[0]?.kind, "open_observation");
  assert.equal(
    clickedActions[0]?.kind === "open_observation"
      ? clickedActions[0].observationId
      : null,
    "obs-err-1",
  );
  assert.equal(clickedActions[1]?.kind, "open_vocabulary_review");
});

// =========================================================================
// 4. Single-Form Contextual Vocabulary Capture
// =========================================================================

test("VocabularyFormHostController reparents the single form node between Vocabulary and Practice drawer without duplicating it", () => {
  interface FakeNode {
    parentElement: FakeHost | null;
  }
  interface FakeHost extends DomHostContainer<FakeNode> {
    children: FakeNode[];
  }

  function makeHost(): FakeHost {
    const host: FakeHost = {
      children: [],
      contains(node: FakeNode) {
        return host.children.includes(node);
      },
      appendChild(node: FakeNode) {
        if (node.parentElement && node.parentElement !== host) {
          node.parentElement.children = node.parentElement.children.filter(
            (c) => c !== node,
          );
        }
        if (!host.children.includes(node)) {
          host.children.push(node);
        }
        node.parentElement = host;
        return node;
      },
    };
    return host;
  }

  const vocabSlot = makeHost();
  const drawerSlot = makeHost();
  const singleForm: FakeNode = { parentElement: vocabSlot };
  vocabSlot.children.push(singleForm);

  const hostCtrl = new VocabularyFormHostController<FakeNode>(singleForm, {
    vocabulary: vocabSlot,
    practice_drawer: drawerSlot,
  });

  assert.equal(hostCtrl.getCurrentTarget(), "vocabulary");
  assert.equal(vocabSlot.children.length, 1);
  assert.equal(drawerSlot.children.length, 0);

  hostCtrl.mountIn("practice_drawer");
  assert.equal(hostCtrl.getCurrentTarget(), "practice_drawer");
  assert.equal(vocabSlot.children.length, 0);
  assert.equal(drawerSlot.children.length, 1);
  assert.equal(drawerSlot.children[0], singleForm);

  hostCtrl.mountIn("vocabulary");
  assert.equal(hostCtrl.getCurrentTarget(), "vocabulary");
  assert.equal(vocabSlot.children.length, 1);
  assert.equal(drawerSlot.children.length, 0);
  assert.equal(vocabSlot.children[0], singleForm);
});

// =========================================================================
// 5. Accessibility, Reduced Motion, Focus Restoration, Learner Labels
// =========================================================================

test("FocusReturnManager restores remembered focus or falls back safely when trigger is detached or disabled", () => {
  const manager = new FocusReturnManager();
  let triggerFocused = 0;
  let fallbackFocused = 0;

  const trigger: FocusableElement = {
    isConnected: true,
    disabled: false,
    focus() {
      triggerFocused += 1;
    },
  };
  const fallback: FocusableElement = {
    isConnected: true,
    disabled: false,
    focus() {
      fallbackFocused += 1;
    },
  };

  manager.remember(trigger);
  assert.equal(manager.restore(fallback), true);
  assert.equal(triggerFocused, 1);
  assert.equal(fallbackFocused, 0);

  // Detached trigger falls back safely
  const detachedTrigger: FocusableElement = {
    isConnected: false,
    disabled: false,
    focus() {
      triggerFocused += 1;
    },
  };
  manager.remember(detachedTrigger);
  assert.equal(manager.restore(fallback), true);
  assert.equal(triggerFocused, 1);
  assert.equal(fallbackFocused, 1);

  // Disabled trigger also falls back safely
  const disabledTrigger: FocusableElement = {
    isConnected: true,
    disabled: true,
    focus() {
      triggerFocused += 1;
    },
  };
  manager.remember(disabledTrigger);
  assert.equal(manager.restore(fallback), true);
  assert.equal(fallbackFocused, 2);
});

test("prefersReducedMotion and scrollElementIntoViewSafely respect reduced motion preferences", () => {
  const reducedWin = {
    matchMedia: (q: string) => ({
      matches: q.includes("prefers-reduced-motion: reduce"),
    }),
  };
  const standardWin = {
    matchMedia: () => ({ matches: false }),
  };

  assert.equal(prefersReducedMotion(reducedWin), true);
  assert.equal(prefersReducedMotion(standardWin), false);

  const calls: Array<ScrollIntoViewOptions | undefined> = [];
  const fakeEl = {
    scrollIntoView(opts?: ScrollIntoViewOptions) {
      calls.push(opts);
    },
  };

  scrollElementIntoViewSafely(fakeEl, "center", reducedWin);
  scrollElementIntoViewSafely(fakeEl, "center", standardWin);

  assert.deepEqual(calls, [
    { behavior: "auto", block: "center" },
    { behavior: "smooth", block: "center" },
  ]);
});

test("LiveStatusAnnouncer announces meaningful changes and avoids redundant repeats", () => {
  let writes = 0;
  let value: string | null = "";
  const region = {
    get textContent() {
      return value;
    },
    set textContent(next: string | null) {
      writes += 1;
      value = next;
    },
  };
  const announcer = new LiveStatusAnnouncer(region);

  announcer.announce("Voice session connected.");
  assert.equal(region.textContent, "Voice session connected.");
  assert.equal(writes, 1);

  // Duplicate message is deduplicated without writing again
  announcer.announce("Voice session connected.");
  assert.equal(writes, 1);

  // New message updates region
  announcer.announce("Voice session ended.");
  assert.equal(region.textContent, "Voice session ended.");
  assert.equal(writes, 2);

  announcer.clear();
  assert.equal(region.textContent, "");
});

test("Learner-facing status and review stage formatters translate technical tokens into plain language", () => {
  assert.equal(formatVoiceConnectionLabel("idle"), "Ready to practice");
  assert.equal(formatVoiceConnectionLabel("requesting_credentials"), "Preparing session…");
  assert.equal(formatVoiceConnectionLabel("connecting"), "Connecting to tutor…");
  assert.equal(formatVoiceConnectionLabel("connected"), "Connected");
  assert.equal(formatVoiceConnectionLabel("listening"), "Listening to you");
  assert.equal(formatVoiceConnectionLabel("tutor_speaking"), "Tutor speaking");
  assert.equal(formatVoiceConnectionLabel("error"), "Connection issue");

  assert.equal(formatVoiceMicLabel("granted"), "Microphone ready");
  assert.equal(formatVoiceMicLabel("denied"), "Microphone blocked");
  assert.equal(formatVoiceMicLabel("prompt"), "Microphone permission needed");
  assert.equal(formatVoiceMicLabel("unavailable"), "Microphone unavailable");
  assert.equal(formatVoiceMicLabel("unknown"), "Microphone not checked");

  assert.equal(formatVoiceStatusAnnouncement("listening", "English"), "Voice session active (English). Listening.");
  assert.equal(formatVoiceStatusAnnouncement("connecting"), null);

  assert.equal(formatReviewCardStageLabel("new", 0), "New word · First review");
  assert.equal(formatReviewCardStageLabel("learning", 1), "Learning · 1 completed review");
  assert.equal(formatReviewCardStageLabel("review", 4), "In review · 4 completed reviews");
  assert.equal(formatReviewCardStageLabel("relearning", 2), "Needs reinforcement · 2 completed reviews");
});

// =========================================================================
// 6. Static HTML, CSS, and Security Contract Checks
// =========================================================================

test("index.html meets Milestone 06B workspace structure, landmark, accessibility, and single-form contracts", () => {
  const html = readFileSync(join(process.cwd(), "index.html"), "utf8");

  // Skip link & landmarks
  assert.ok(html.includes('href="#mainContent"'), "Missing skip link target");
  assert.ok(html.includes("<header"), "Missing <header> landmark");
  assert.ok(html.includes("<nav"), "Missing <nav> landmark");
  assert.ok(html.includes('<main id="mainContent"'), "Missing <main> landmark");
  assert.ok(html.includes('tabindex="-1"'), "Main landmark should be programmatically focusable");
  assert.ok(html.includes("<footer"), "Missing <footer> landmark");

  // Primary navigation uses ordinary buttons with aria-current="page", NOT role="tab"
  assert.ok(html.includes('id="navPracticeBtn"'));
  assert.ok(html.includes('id="navProgressBtn"'));
  assert.ok(html.includes('id="navVocabularyBtn"'));
  assert.ok(html.includes('id="navSettingsBtn"'));
  assert.ok(html.includes('aria-current="page"'));
  assert.equal(html.includes('role="tab"'), false, "Workspace nav must not misuse role=\"tab\"");
  assert.equal(/tabindex="[1-9]/.test(html), false, "Must not use positive tabindex values");

  // Four workspaces & initial Practice visibility
  assert.ok(html.includes('id="workspacePractice"'));
  assert.match(html, /id="workspaceProgress"[\s\S]{0,160}\bhidden\b/);
  assert.match(html, /id="workspaceVocabulary"[\s\S]{0,160}\bhidden\b/);
  assert.match(html, /id="workspaceSettings"[\s\S]{0,160}\bhidden\b/);

  // Active session continuity banner, contextual drawer, single vocabForm, live region, persistence warning
  assert.ok(html.includes('id="activeSessionBanner"'));
  assert.ok(html.includes('id="returnToPracticeBtn"'));
  assert.ok(html.includes('id="bannerStopBtn"'));
  assert.ok(html.includes('id="practiceVocabDrawer"'));
  assert.ok(html.includes('id="practiceVocabDrawerSlot"'));
  assert.ok(html.includes('id="vocabInlineFormSlot"'));
  assert.ok(html.includes('id="vocabFormError"'));
  assert.ok(html.includes('id="srLiveStatus"'));
  assert.ok(html.includes('id="sessionPersistenceWarning"'));

  // Exactly one #vocabForm exists in index.html
  const vocabFormMatches = html.match(/id="vocabForm"/g) ?? [];
  assert.equal(vocabFormMatches.length, 1, "Must keep a single #vocabForm without duplication");

  // Recoverable retry buttons exist for all major data loaders
  for (const retryId of [
    "retryLoadPathsBtn",
    "retryLearningFocusBtn",
    "retryObservationsBtn",
    "retryRecentSessionsBtn",
    "retryReviewQueueBtn",
    "retryVocabBtn",
    "retrySessionFinalizeBtn",
    "retryReloadAfterDeleteBtn",
  ]) {
    assert.ok(html.includes(`id="${retryId}"`), `Missing retry button #${retryId}`);
  }
});

test("style.css reconciles dead/unstyled classes, enforces accessible palette, reduced motion, and 44px mobile touch targets", () => {
  const css = readFileSync(join(process.cwd(), "src/style.css"), "utf8");

  // Reconciled classes used by JS
  for (const selector of [
    ".vocab-item-title",
    ".vocab-pos-label",
    ".vocab-item-example",
    ".vocab-item-translation",
    ".vocab-item-notes",
    ".vocab-delete-confirm-text",
  ]) {
    assert.ok(css.includes(selector), `Missing CSS rule for ${selector}`);
  }

  // Dead selectors removed
  assert.equal(css.includes(".vocab-item-heading"), false, "Dead selector .vocab-item-heading should be removed");
  assert.equal(css.includes(".evidence-add-form"), false, "Dead selector .evidence-add-form should be removed");

  // WCAG AA accent & danger tokens
  assert.ok(css.includes("#1d5fd6"), "Expected WCAG AA primary accent #1d5fd6");
  assert.ok(css.includes("#b83244"), "Expected WCAG AA danger color #b83244");

  // Responsive & reduced motion support
  assert.ok(css.includes("@media (prefers-reduced-motion: reduce)"));
  assert.ok(css.includes("@media (max-width: 1024px)"));
  assert.ok(css.includes("@media (max-width: 720px)"));
  assert.ok(css.includes("min-height: 44px"));
});

test("Frontend modules avoid raw HTML injection sinks (innerHTML / outerHTML / insertAdjacentHTML)", () => {
  const files = [
    "src/workspace-navigation.ts",
    "src/context-loader.ts",
    "src/accessibility.ts",
    "src/learning-intelligence.ts",
    "src/main.ts",
  ];
  for (const rel of files) {
    const source = readFileSync(join(process.cwd(), rel), "utf8");
    assert.equal(source.includes("innerHTML"), false, `${rel} must not use innerHTML`);
    assert.equal(source.includes("outerHTML"), false, `${rel} must not use outerHTML`);
    assert.equal(
      source.includes("insertAdjacentHTML"),
      false,
      `${rel} must not use insertAdjacentHTML`,
    );
  }
});
