import assert from "node:assert/strict";
import { test } from "node:test";
import type { LearningPath } from "@mypersonaltutor/shared";
import {
  canStartSessionForPath,
  formatActiveLanguageIndicator,
  formatLearningPathLabel,
  isInitialPathLanguage,
  pickActiveLearningPathId,
  replaceLearningPath,
} from "../src/learning-paths.ts";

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
