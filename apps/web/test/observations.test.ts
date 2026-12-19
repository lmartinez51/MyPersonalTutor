import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type {
  LearningObservation,
  LearningObservationEvidence,
} from "@mypersonaltutor/shared";
import {
  applyEvidenceLoaded,
  applyEvidenceLoadFailed,
  applyObservationSaved,
  applyObservationSaveFailed,
  applyObservationsListFailed,
  applyObservationsListLoaded,
  beginObservationSave,
  beginObservationsListLoad,
  buildObservationEvidenceUrl,
  buildObservationItemUrl,
  buildObservationsContextKey,
  buildObservationsListUrl,
  closeObservationEvidencePanel,
  closeObservationForm,
  createInitialObservationsState,
  formatObservationEvidenceCount,
  formatObservationHeading,
  formatObservationKindLabel,
  formatObservationStatusLabel,
  getAvailableObservationStatusActions,
  getObservationEmptyStateMessage,
  openEditObservationForm,
  openObservationEvidencePanel,
  resetObservationsForContext,
  validateObservationEditDraft,
} from "../src/observations.js";

function makeObservation(
  overrides: Partial<LearningObservation> & { id: string },
): LearningObservation {
  return {
    id: overrides.id,
    learningPathId: overrides.learningPathId ?? "path-en",
    kind: overrides.kind ?? "recurring_error",
    title: overrides.title ?? "Omitting third-person -s",
    description:
      overrides.description ??
      "Drops -s in spontaneous present simple sentences.",
    status: overrides.status ?? "active",
    createdAt: overrides.createdAt ?? "2026-12-18T10:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-18T10:00:00.000Z",
    evidenceCount: overrides.evidenceCount ?? 0,
  };
}

function makeEvidence(
  overrides: Partial<LearningObservationEvidence> & {
    observationId: string;
    sessionId: string;
  },
): LearningObservationEvidence {
  return {
    observationId: overrides.observationId,
    sessionId: overrides.sessionId,
    learningPathId: overrides.learningPathId ?? "path-en",
    note: overrides.note ?? "Happened twice during roleplay.",
    observedAt: overrides.observedAt ?? "2026-12-18T10:30:00.000Z",
    session: overrides.session ?? {
      id: overrides.sessionId,
      topic: "Ordering coffee",
      status: "completed",
      endReason: "normal_completion",
      startedAt: "2026-12-18T10:00:00.000Z",
    },
  };
}

test("headings, human-readable labels, URL builders, and kind-restricted status actions match domain rules", () => {
  assert.equal(
    formatObservationHeading("English"),
    "Learning Observations — English",
  );
  assert.equal(
    formatObservationHeading("  Portuguese "),
    "Learning Observations — Portuguese",
  );
  assert.equal(formatObservationHeading(null), "Learning Observations");

  assert.equal(formatObservationKindLabel("recurring_error"), "Recurring Error");
  assert.equal(
    formatObservationKindLabel("demonstrated_strength"),
    "Demonstrated Strength",
  );
  assert.equal(
    formatObservationKindLabel("learning_strategy"),
    "Learning Strategy",
  );

  assert.equal(formatObservationStatusLabel("active"), "Active");
  assert.equal(formatObservationStatusLabel("resolved"), "Resolved");
  assert.equal(formatObservationStatusLabel("archived"), "Archived");

  assert.equal(formatObservationEvidenceCount(0), "No sessions linked");
  assert.equal(formatObservationEvidenceCount(1), "1 session");
  assert.equal(formatObservationEvidenceCount(3), "3 sessions");

  assert.equal(
    buildObservationsListUrl("learner-1", "path-en", {
      status: "active",
      kind: "recurring_error",
      q: "  verb tense  ",
    }),
    "/api/learners/learner-1/paths/path-en/observations?status=active&kind=recurring_error&q=verb+tense",
  );
  assert.equal(
    buildObservationItemUrl("learner-1", "path-en", "obs-1"),
    "/api/learners/learner-1/paths/path-en/observations/obs-1",
  );
  assert.equal(
    buildObservationEvidenceUrl("learner-1", "path-en", "obs-1"),
    "/api/learners/learner-1/paths/path-en/observations/obs-1/evidence",
  );

  // Kind-restricted status transitions
  assert.deepEqual(
    getAvailableObservationStatusActions({
      kind: "recurring_error",
      status: "active",
    }),
    [
      { nextStatus: "resolved", label: "Resolve" },
      { nextStatus: "archived", label: "Archive" },
    ],
  );
  assert.deepEqual(
    getAvailableObservationStatusActions({
      kind: "demonstrated_strength",
      status: "active",
    }),
    [{ nextStatus: "archived", label: "Archive" }],
  );
  assert.deepEqual(
    getAvailableObservationStatusActions({
      kind: "learning_strategy",
      status: "active",
    }),
    [{ nextStatus: "archived", label: "Archive" }],
  );
  assert.deepEqual(
    getAvailableObservationStatusActions({
      kind: "recurring_error",
      status: "resolved",
    }),
    [
      { nextStatus: "active", label: "Restore" },
      { nextStatus: "archived", label: "Archive" },
    ],
  );
  assert.deepEqual(
    getAvailableObservationStatusActions({
      kind: "demonstrated_strength",
      status: "archived",
    }),
    [{ nextStatus: "active", label: "Restore" }],
  );
});

test("edit-only validation, duplicate save blocking, error recovery, and save completion", () => {
  const ctx = buildObservationsContextKey("learner-1", "path-en");
  assert.equal(ctx, "learner-1:path-en");

  // Validation rejects blank / oversized fields
  assert.equal(
    validateObservationEditDraft({
      title: "   ",
      description: "Valid description",
    }).ok,
    false,
  );
  assert.equal(
    validateObservationEditDraft({
      title: "Valid title",
      description: "\n\t ",
    }).ok,
    false,
  );
  assert.equal(
    validateObservationEditDraft({
      title: "t".repeat(121),
      description: "Valid description",
    }).ok,
    false,
  );
  assert.equal(
    validateObservationEditDraft({
      title: "Valid title",
      description: "d".repeat(2001),
    }).ok,
    false,
  );

  // Cannot save without an active observation being edited
  let state = createInitialObservationsState(ctx);
  assert.equal(
    beginObservationSave(state, {
      title: "Not editing",
      description: "Should not be allowed",
    }).allowed,
    false,
  );

  const existingObs = makeObservation({
    id: "obs-1",
    kind: "learning_strategy",
    title: "Pause before answering",
    description: "Take two seconds to plan verb tense.",
  });
  state = openEditObservationForm(state, existingObs);
  assert.equal(state.editorOpen, true);
  assert.equal(state.editingObservationId, existingObs.id);
  assert.equal(state.editingKind, "learning_strategy");

  const started = beginObservationSave(state, {
    title: "  Pause briefly before answering  ",
    description: "  Plan the verb tense before speaking.  ",
  });
  assert.equal(started.allowed, true);
  assert.equal(started.editingObservationId, existingObs.id);
  assert.deepEqual(started.payload, {
    title: "Pause briefly before answering",
    description: "Plan the verb tense before speaking.",
  });
  assert.equal(started.nextState.isSavingObservation, true);

  // Duplicate submission blocked while in flight
  const duplicate = beginObservationSave(started.nextState, {
    title: "Pause briefly before answering",
    description: "Plan the verb tense before speaking.",
  });
  assert.equal(duplicate.allowed, false);

  // Save failure keeps editor open for retry
  const failed = applyObservationSaveFailed(
    started.nextState,
    "Network error",
    started.guard,
  );
  assert.equal(failed.editorOpen, true);
  assert.equal(failed.isSavingObservation, false);
  assert.equal(failed.editorError, "Network error");

  // Retry succeeds and closes editor
  const retry = beginObservationSave(failed, failed.editorDraft);
  assert.equal(retry.allowed, true);
  const saved = applyObservationSaved(
    retry.nextState,
    makeObservation({
      id: existingObs.id,
      kind: "learning_strategy",
      title: "Pause briefly before answering",
      description: "Plan the verb tense before speaking.",
    }),
    retry.guard,
  );
  assert.equal(saved.editorOpen, false);
  assert.equal(saved.isSavingObservation, false);
  assert.equal(saved.notice, 'Updated "Pause briefly before answering".');

  // Closing editor invalidates pending edit save
  const reopen = openEditObservationForm(saved, existingObs);
  const editAgain = beginObservationSave(reopen, {
    title: "Another title",
    description: "Another description",
  });
  assert.equal(editAgain.allowed, true);
  const closed = closeObservationForm(editAgain.nextState);
  assert.equal(closed.editorOpen, false);
  assert.equal(
    applyObservationSaved(closed, existingObs, editAgain.guard),
    closed,
  );
});

test("stale list, edit save, and read-only evidence responses cannot overwrite another observation or learner/path context", () => {
  const enContext = "learner-1:path-en";
  const ptContext = "learner-1:path-pt";

  // 1. Stale list load from English path ignored after switching to Portuguese path
  let state = createInitialObservationsState(enContext);
  const enLoad = beginObservationsListLoad(state, enContext);
  state = resetObservationsForContext(enLoad.nextState, ptContext);
  assert.equal(state.contextKey, ptContext);

  const afterStaleList = applyObservationsListLoaded(
    state,
    [makeObservation({ id: "obs-en-leaked", learningPathId: "path-en" })],
    enLoad.guard,
  );
  assert.equal(afterStaleList, state);
  assert.deepEqual(afterStaleList.items, []);

  assert.equal(
    applyObservationsListFailed(state, "Stale error", enLoad.guard),
    state,
  );

  // 2. Stale edit save from Portuguese path ignored after switching back to English path
  const ptObs = makeObservation({ id: "obs-pt", learningPathId: "path-pt" });
  const ptEditor = openEditObservationForm(state, ptObs);
  const ptSave = beginObservationSave(ptEditor, {
    title: "Ser vs estar",
    description: "Temporary state confusion",
  });
  assert.equal(ptSave.allowed, true);
  const backToEn = resetObservationsForContext(ptSave.nextState, enContext);
  assert.equal(
    applyObservationSaved(backToEn, ptObs, ptSave.guard),
    backToEn,
  );
  assert.equal(
    applyObservationSaveFailed(backToEn, "Stale save error", ptSave.guard),
    backToEn,
  );

  // 3. Stale read-only evidence GET from Observation A cannot overwrite Observation B's panel
  const obsA = makeObservation({ id: "obs-A" });
  const obsB = makeObservation({ id: "obs-B" });
  const enList = beginObservationsListLoad(backToEn, enContext);
  state = applyObservationsListLoaded(enList.nextState, [obsA, obsB], enList.guard);

  const openEvA = openObservationEvidencePanel(state, obsA.id);
  const openEvB = openObservationEvidencePanel(openEvA.nextState, obsB.id);
  const loadedB = applyEvidenceLoaded(
    openEvB.nextState,
    [makeEvidence({ observationId: obsB.id, sessionId: "sess-B" })],
    openEvB.guard,
  );
  assert.equal(loadedB.evidenceItems.length, 1);

  assert.equal(
    applyEvidenceLoaded(
      loadedB,
      [makeEvidence({ observationId: obsA.id, sessionId: "sess-A" })],
      openEvA.guard,
    ),
    loadedB,
  );
  assert.equal(
    applyEvidenceLoadFailed(loadedB, "Stale obsA load error", openEvA.guard),
    loadedB,
  );

  // Closing evidence panel invalidates in-flight evidence load
  const reopenedA = openObservationEvidencePanel(loadedB, obsA.id);
  const closedPanel = closeObservationEvidencePanel(reopenedA.nextState);
  assert.equal(
    applyEvidenceLoaded(
      closedPanel,
      [makeEvidence({ observationId: obsA.id, sessionId: "sess-A" })],
      reopenedA.guard,
    ),
    closedPanel,
  );
});

test("empty-state messaging reflects automatic generation, UI removes manual create/evidence forms, and web source avoids innerHTML", () => {
  const defaultEmpty = getObservationEmptyStateMessage(
    {
      statusFilter: "active",
      kindFilter: "all",
      searchQuery: "",
      isLoadingList: false,
    },
    "English",
  );
  assert.ok(defaultEmpty.includes("automatically"));

  const htmlLikeQuery = '<img src=x onerror="alert(1)">';
  const msg = getObservationEmptyStateMessage(
    {
      statusFilter: "active",
      kindFilter: "all",
      searchQuery: htmlLikeQuery,
      isLoadingList: false,
    },
    "English",
  );
  assert.equal(msg, `No English observations match "${htmlLikeQuery}".`);

  // Verify index.html omits manual Add Observation and Add Evidence forms, and includes analysis status
  const indexHtml = readFileSync(
    join(import.meta.dirname, "..", "index.html"),
    "utf8",
  );
  assert.equal(indexHtml.includes('id="addObservationBtn"'), false);
  assert.equal(indexHtml.includes('id="observationEvidenceForm"'), false);
  assert.equal(indexHtml.includes('id="observationKindSelect"'), false);
  assert.equal(indexHtml.includes('id="sessionAnalysisStatus"'), true);

  // Verify no innerHTML / outerHTML / insertAdjacentHTML usage in apps/web/src
  const webSrcDir = join(import.meta.dirname, "..", "src");
  const sourceFiles = readdirSync(webSrcDir).filter((file) =>
    file.endsWith(".ts"),
  );
  assert.ok(sourceFiles.length > 0);
  for (const file of sourceFiles) {
    const content = readFileSync(join(webSrcDir, file), "utf8");
    assert.equal(
      /\b(innerHTML|outerHTML|insertAdjacentHTML)\b/.test(content),
      false,
      `Unsafe HTML sink found in apps/web/src/${file}`,
    );
  }
});
