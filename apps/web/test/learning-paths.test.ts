import assert from "node:assert/strict";
import { test } from "node:test";
import type { LearningPath, RealtimeModel } from "@mypersonaltutor/shared";
import {
  canStartSessionForPath,
  captureVoiceSessionContext,
  formatActiveLanguageIndicator,
  formatLearningPathLabel,
  isInitialPathLanguage,
  pickActiveLearningPathId,
  replaceLearningPath,
} from "../src/learning-paths.ts";
import {
  isVoiceContextLocked,
  type VoiceConnectionState,
} from "../src/realtime-client.ts";

function makePath(overrides: Partial<LearningPath> = {}): LearningPath {
  return {
    id: "path-en",
    learnerId: "learner-1",
    targetLanguage: "English",
    cefrLevel: null,
    correctionMode: "important-mistakes-only",
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
    ...overrides,
  };
}

test("learning path labels distinguish initial English/Portuguese paths, unconfigured CEFR, and migrated legacy paths", () => {
  const englishConfigured = makePath({
    id: "path-en",
    targetLanguage: "English",
    cefrLevel: "B1",
  });
  const portugueseUnconfigured = makePath({
    id: "path-pt",
    targetLanguage: "Portuguese",
    cefrLevel: null,
  });
  const frenchLegacy = makePath({
    id: "path-fr",
    targetLanguage: "French",
    cefrLevel: "A2",
  });

  assert.equal(isInitialPathLanguage("English"), true);
  assert.equal(isInitialPathLanguage("portuguese"), true);
  assert.equal(isInitialPathLanguage("French"), false);

  assert.equal(formatLearningPathLabel(englishConfigured), "English (B1)");
  assert.equal(
    formatLearningPathLabel(portugueseUnconfigured),
    "Portuguese (Set CEFR)",
  );
  assert.equal(
    formatLearningPathLabel(frenchLegacy),
    "French · Legacy (A2)",
  );

  assert.equal(
    formatActiveLanguageIndicator(englishConfigured, "Spanish"),
    "Target: English (B1) · Support: Spanish",
  );
  assert.equal(
    formatActiveLanguageIndicator(portugueseUnconfigured, "Spanish"),
    "Target: Portuguese (CEFR needed) · Support: Spanish",
  );
  assert.equal(
    formatActiveLanguageIndicator(null, "Spanish"),
    "Target: — · Support: Spanish",
  );
});

test("canStartSessionForPath blocks null or unconfigured paths and allows configured paths", () => {
  const noPath = canStartSessionForPath(null);
  assert.equal(noPath.ok, false);

  const unconfigured = canStartSessionForPath(
    makePath({ targetLanguage: "Portuguese", cefrLevel: null }),
  );
  assert.equal(unconfigured.ok, false);
  if (!unconfigured.ok) {
    assert.match(unconfigured.reason, /Portuguese/);
    assert.match(unconfigured.reason, /CEFR/);
  }

  const configured = canStartSessionForPath(
    makePath({ targetLanguage: "English", cefrLevel: "B1" }),
  );
  assert.deepEqual(configured, { ok: true });
});

test("replaceLearningPath updates only the target path without mutating sibling paths", () => {
  const english = makePath({
    id: "path-en",
    targetLanguage: "English",
    cefrLevel: null,
    correctionMode: "important-mistakes-only",
  });
  const portuguese = makePath({
    id: "path-pt",
    targetLanguage: "Portuguese",
    cefrLevel: "A1",
    correctionMode: "end-of-session",
  });

  const initial = [english, portuguese];
  const updatedEnglish: LearningPath = {
    ...english,
    cefrLevel: "B2",
    correctionMode: "after-every-reply",
  };

  const next = replaceLearningPath(initial, updatedEnglish);
  assert.equal(next[0]!.cefrLevel, "B2");
  assert.equal(next[0]!.correctionMode, "after-every-reply");
  assert.equal(next[1]!.cefrLevel, "A1");
  assert.equal(next[1]!.correctionMode, "end-of-session");
  // Original array untouched
  assert.equal(initial[0]!.cefrLevel, null);
});

test("pickActiveLearningPathId preserves selected path when present and falls back to first path", () => {
  const paths = [
    makePath({ id: "path-en", targetLanguage: "English" }),
    makePath({ id: "path-pt", targetLanguage: "Portuguese" }),
  ];

  assert.equal(pickActiveLearningPathId(paths, "path-pt"), "path-pt");
  assert.equal(pickActiveLearningPathId(paths, "missing-id"), "path-en");
  assert.equal(pickActiveLearningPathId([], "path-en"), null);
});

test("isVoiceContextLocked locks context during connection and active states and unlocks on idle, disconnected, and error", () => {
  const lockedStates: readonly VoiceConnectionState[] = [
    "requesting_credentials",
    "connecting",
    "connected",
    "listening",
    "tutor_speaking",
    "reconnecting",
  ];
  const unlockedStates: readonly VoiceConnectionState[] = [
    "idle",
    "disconnected",
    "error",
  ];

  for (const state of lockedStates) {
    assert.equal(
      isVoiceContextLocked(state),
      true,
      `Expected ${state} to lock tutor context controls`,
    );
  }

  for (const state of unlockedStates) {
    assert.equal(
      isVoiceContextLocked(state),
      false,
      `Expected ${state} to unlock tutor context controls`,
    );
  }
});

test("captureVoiceSessionContext validates learner, path, CEFR, and path ownership", () => {
  const validPath = makePath({
    id: "path-en",
    learnerId: "learner-1",
    targetLanguage: "English",
    cefrLevel: "B1",
  });

  const missingLearner = captureVoiceSessionContext({
    learnerId: null,
    path: validPath,
    scenario: "Natural everyday conversation",
    model: "gpt-realtime-2.1",
  });
  assert.equal(missingLearner.ok, false);

  const missingPath = captureVoiceSessionContext({
    learnerId: "learner-1",
    path: null,
    scenario: "Natural everyday conversation",
    model: "gpt-realtime-2.1",
  });
  assert.equal(missingPath.ok, false);

  const unconfiguredPath = captureVoiceSessionContext({
    learnerId: "learner-1",
    path: makePath({
      id: "path-pt",
      learnerId: "learner-1",
      targetLanguage: "Portuguese",
      cefrLevel: null,
    }),
    scenario: "Ordering coffee and pastries at a cafe",
    model: "gpt-realtime-2.1",
  });
  assert.equal(unconfiguredPath.ok, false);
  if (!unconfiguredPath.ok) {
    assert.equal(unconfiguredPath.focusCefr, true);
    assert.match(unconfiguredPath.reason, /Portuguese/);
  }

  const mismatchedOwnership = captureVoiceSessionContext({
    learnerId: "learner-2",
    path: validPath,
    scenario: "Natural everyday conversation",
    model: "gpt-realtime-2.1",
  });
  assert.equal(mismatchedOwnership.ok, false);
  if (!mismatchedOwnership.ok) {
    assert.match(mismatchedOwnership.reason, /does not belong/i);
  }
});

test("captureVoiceSessionContext returns a frozen snapshot immune to subsequent mutable UI state changes across async boundaries", async () => {
  let mutableLearnerId = "learner-1";
  let mutablePath = makePath({
    id: "path-en",
    learnerId: "learner-1",
    targetLanguage: "English",
    cefrLevel: "B1",
  });
  let mutableScenario = "Ordering coffee and pastries at a cafe";
  let mutableModel: RealtimeModel = "gpt-realtime-2.1";

  const captured = captureVoiceSessionContext({
    learnerId: mutableLearnerId,
    path: mutablePath,
    scenario: mutableScenario,
    model: mutableModel,
  });

  assert.equal(captured.ok, true);
  if (!captured.ok) {
    assert.fail("Expected valid session context capture");
  }

  assert.equal(Object.isFrozen(captured.context), true);

  // Simulate async credential provisioning and WebRTC connect while external
  // mutable UI state changes to a different learner, path, scenario, and model.
  await Promise.resolve();
  mutableLearnerId = "learner-2";
  mutablePath = makePath({
    id: "path-pt",
    learnerId: "learner-2",
    targetLanguage: "Portuguese",
    cefrLevel: "A2",
  });
  mutableScenario = "Practicing a job interview";
  mutableModel = "gpt-realtime-2.1-mini";

  assert.deepEqual(captured.context, {
    learnerId: "learner-1",
    learningPathId: "path-en",
    scenario: "Ordering coffee and pastries at a cafe",
    model: "gpt-realtime-2.1",
  });
});
