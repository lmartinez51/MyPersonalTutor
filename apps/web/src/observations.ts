import type {
  LearningObservation,
  LearningObservationEvidence,
  LearningObservationKind,
  LearningObservationKindFilter,
  LearningObservationStatus,
  LearningObservationStatusFilter,
  UpdateLearningObservationRequest,
} from "@mypersonaltutor/shared";

export const OBSERVATION_TITLE_MAX_LENGTH = 120;
export const OBSERVATION_DESCRIPTION_MAX_LENGTH = 2000;

export interface ObservationEditDraft {
  title: string;
  description: string;
}

export interface ObservationStatusAction {
  nextStatus: LearningObservationStatus;
  label: string;
}

export interface ObservationsListGuard {
  listSeq: number;
  contextKey: string | null;
}

export interface ObservationSaveGuard {
  saveSeq: number;
  contextKey: string | null;
  editingObservationId: string;
}

export interface ObservationEvidenceLoadGuard {
  evidenceLoadSeq: number;
  contextKey: string | null;
  observationId: string;
}

export interface ObservationsUiState {
  contextKey: string | null;
  statusFilter: LearningObservationStatusFilter;
  kindFilter: LearningObservationKindFilter;
  searchQuery: string;
  items: LearningObservation[];
  isLoadingList: boolean;
  listSeq: number;
  error: string | null;
  notice: string | null;
  pendingDeleteId: string | null;

  editorOpen: boolean;
  editingObservationId: string | null;
  editingKind: LearningObservationKind | null;
  editorDraft: ObservationEditDraft;
  isSavingObservation: boolean;
  saveSeq: number;
  editorError: string | null;

  evidenceObservationId: string | null;
  evidenceItems: LearningObservationEvidence[];
  isLoadingEvidence: boolean;
  evidenceLoadSeq: number;
  evidenceError: string | null;
}

export type ValidateObservationEditDraftResult =
  | {
      ok: true;
      payload: Pick<UpdateLearningObservationRequest, "title" | "description">;
    }
  | {
      ok: false;
      error: string;
    };

export type BeginObservationSaveResult =
  | {
      allowed: true;
      nextState: ObservationsUiState;
      payload: Pick<UpdateLearningObservationRequest, "title" | "description">;
      editingObservationId: string;
      guard: ObservationSaveGuard;
    }
  | {
      allowed: false;
      nextState: ObservationsUiState;
    };

export function emptyObservationEditDraft(): ObservationEditDraft {
  return {
    title: "",
    description: "",
  };
}

export function buildObservationsContextKey(
  learnerId: string | null,
  learningPathId: string | null,
): string | null {
  if (!learnerId || !learningPathId) {
    return null;
  }
  return `${learnerId}:${learningPathId}`;
}

export function buildObservationsListUrl(
  learnerId: string,
  pathId: string,
  filters: {
    status: LearningObservationStatusFilter;
    kind: LearningObservationKindFilter;
    q?: string | undefined;
  },
): string {
  const query = new URLSearchParams({
    status: filters.status,
    kind: filters.kind,
  });
  const trimmedQ = filters.q?.trim();
  if (trimmedQ) {
    query.set("q", trimmedQ);
  }
  return `/api/learners/${learnerId}/paths/${pathId}/observations?${query.toString()}`;
}

export function buildObservationItemUrl(
  learnerId: string,
  pathId: string,
  observationId: string,
): string {
  return `/api/learners/${learnerId}/paths/${pathId}/observations/${observationId}`;
}

export function buildObservationEvidenceUrl(
  learnerId: string,
  pathId: string,
  observationId: string,
): string {
  return `/api/learners/${learnerId}/paths/${pathId}/observations/${observationId}/evidence`;
}

export function formatObservationHeading(
  targetLanguage: string | null | undefined,
): string {
  const trimmed = targetLanguage?.trim();
  return trimmed
    ? `Learning Observations — ${trimmed}`
    : "Learning Observations";
}

export function formatObservationKindLabel(
  kind: LearningObservationKind,
): string {
  switch (kind) {
    case "recurring_error":
      return "Recurring Error";
    case "demonstrated_strength":
      return "Demonstrated Strength";
    case "learning_strategy":
      return "Learning Strategy";
  }
}

export function formatObservationStatusLabel(
  status: LearningObservationStatus,
): string {
  switch (status) {
    case "active":
      return "Active";
    case "resolved":
      return "Resolved";
    case "archived":
      return "Archived";
  }
}

export function formatObservationEvidenceCount(count: number): string {
  if (count <= 0) {
    return "No sessions linked";
  }
  return count === 1 ? "1 session" : `${count} sessions`;
}

export function getAvailableObservationStatusActions(
  observation: Pick<LearningObservation, "kind" | "status">,
): ObservationStatusAction[] {
  if (observation.status === "active") {
    if (observation.kind === "recurring_error") {
      return [
        { nextStatus: "resolved", label: "Resolve" },
        { nextStatus: "archived", label: "Archive" },
      ];
    }
    return [{ nextStatus: "archived", label: "Archive" }];
  }

  if (observation.status === "resolved") {
    return [
      { nextStatus: "active", label: "Restore" },
      { nextStatus: "archived", label: "Archive" },
    ];
  }

  return [{ nextStatus: "active", label: "Restore" }];
}

export function getObservationEmptyStateMessage(
  state: Pick<
    ObservationsUiState,
    "statusFilter" | "kindFilter" | "searchQuery" | "isLoadingList"
  >,
  targetLanguage: string | null | undefined,
): string {
  if (!targetLanguage) {
    return "Select a learner and learning path to review learning observations.";
  }
  if (state.isLoadingList) {
    return `Loading ${targetLanguage} learning observations…`;
  }
  if (state.searchQuery.trim().length > 0) {
    return `No ${targetLanguage} observations match "${state.searchQuery.trim()}".`;
  }
  if (state.kindFilter !== "all" || state.statusFilter !== "active") {
    const statusText =
      state.statusFilter === "all"
        ? ""
        : `${formatObservationStatusLabel(state.statusFilter).toLowerCase()} `;
    const kindText =
      state.kindFilter === "all"
        ? "observations"
        : `${formatObservationKindLabel(state.kindFilter).toLowerCase()} observations`;
    return `No ${statusText}${kindText} recorded for ${targetLanguage}.`;
  }
  return `No active learning observations for ${targetLanguage} yet. Observations are generated automatically after completed practice sessions.`;
}

export function validateObservationEditDraft(
  draft: ObservationEditDraft,
): ValidateObservationEditDraftResult {
  const title = draft.title.normalize("NFC").trim();
  if (title.length === 0) {
    return { ok: false, error: "Enter a title for this observation." };
  }
  if (title.length > OBSERVATION_TITLE_MAX_LENGTH) {
    return {
      ok: false,
      error: `Title must be ${OBSERVATION_TITLE_MAX_LENGTH} characters or fewer.`,
    };
  }

  const description = draft.description.normalize("NFC").trim();
  if (description.length === 0) {
    return {
      ok: false,
      error: "Enter a description for this observation.",
    };
  }
  if (description.length > OBSERVATION_DESCRIPTION_MAX_LENGTH) {
    return {
      ok: false,
      error: `Description must be ${OBSERVATION_DESCRIPTION_MAX_LENGTH} characters or fewer.`,
    };
  }

  return {
    ok: true,
    payload: {
      title,
      description,
    },
  };
}

export function createInitialObservationsState(
  contextKey: string | null = null,
): ObservationsUiState {
  return {
    contextKey,
    statusFilter: "active",
    kindFilter: "all",
    searchQuery: "",
    items: [],
    isLoadingList: false,
    listSeq: 0,
    error: null,
    notice: null,
    pendingDeleteId: null,

    editorOpen: false,
    editingObservationId: null,
    editingKind: null,
    editorDraft: emptyObservationEditDraft(),
    isSavingObservation: false,
    saveSeq: 0,
    editorError: null,

    evidenceObservationId: null,
    evidenceItems: [],
    isLoadingEvidence: false,
    evidenceLoadSeq: 0,
    evidenceError: null,
  };
}

/**
 * Reset all observation list, filter, editor, and evidence state when the
 * learner or learning path changes. Monotonically increments all request
 * sequence counters so in-flight responses from the prior context are ignored.
 */
export function resetObservationsForContext(
  state: ObservationsUiState,
  contextKey: string | null,
): ObservationsUiState {
  return {
    ...createInitialObservationsState(contextKey),
    listSeq: state.listSeq + 1,
    saveSeq: state.saveSeq + 1,
    evidenceLoadSeq: state.evidenceLoadSeq + 1,
  };
}

export function beginObservationsListLoad(
  state: ObservationsUiState,
  contextKey: string | null,
): { nextState: ObservationsUiState; guard: ObservationsListGuard } {
  const nextListSeq = state.listSeq + 1;
  return {
    nextState: {
      ...state,
      contextKey,
      isLoadingList: true,
      listSeq: nextListSeq,
      error: null,
    },
    guard: {
      listSeq: nextListSeq,
      contextKey,
    },
  };
}

export function applyObservationsListLoaded(
  state: ObservationsUiState,
  items: readonly LearningObservation[],
  guard: ObservationsListGuard,
): ObservationsUiState {
  if (
    state.contextKey !== guard.contextKey ||
    state.listSeq !== guard.listSeq
  ) {
    return state;
  }

  return {
    ...state,
    items: [...items],
    isLoadingList: false,
    error: null,
  };
}

export function applyObservationsListFailed(
  state: ObservationsUiState,
  errorMessage: string,
  guard: ObservationsListGuard,
): ObservationsUiState {
  if (
    state.contextKey !== guard.contextKey ||
    state.listSeq !== guard.listSeq
  ) {
    return state;
  }

  return {
    ...state,
    isLoadingList: false,
    error: errorMessage,
  };
}

export function openEditObservationForm(
  state: ObservationsUiState,
  observation: LearningObservation,
): ObservationsUiState {
  return {
    ...state,
    editorOpen: true,
    editingObservationId: observation.id,
    editingKind: observation.kind,
    editorDraft: {
      title: observation.title,
      description: observation.description,
    },
    isSavingObservation: false,
    saveSeq: state.saveSeq + 1,
    editorError: null,
    notice: null,
    pendingDeleteId: null,
  };
}

export function closeObservationForm(
  state: ObservationsUiState,
): ObservationsUiState {
  return {
    ...state,
    editorOpen: false,
    editingObservationId: null,
    editingKind: null,
    editorDraft: emptyObservationEditDraft(),
    isSavingObservation: false,
    saveSeq: state.saveSeq + 1,
    editorError: null,
  };
}

export function beginObservationSave(
  state: ObservationsUiState,
  draft: ObservationEditDraft,
): BeginObservationSaveResult {
  if (
    !state.editorOpen ||
    !state.editingObservationId ||
    state.isSavingObservation ||
    !state.contextKey
  ) {
    return { allowed: false, nextState: state };
  }

  const copiedDraft: ObservationEditDraft = {
    title: draft.title,
    description: draft.description,
  };

  const validation = validateObservationEditDraft(copiedDraft);
  if (!validation.ok) {
    return {
      allowed: false,
      nextState: {
        ...state,
        editorDraft: copiedDraft,
        editorError: validation.error,
      },
    };
  }

  const nextSaveSeq = state.saveSeq + 1;
  const editingObservationId = state.editingObservationId;

  return {
    allowed: true,
    nextState: {
      ...state,
      editorDraft: copiedDraft,
      isSavingObservation: true,
      saveSeq: nextSaveSeq,
      editorError: null,
      notice: null,
    },
    payload: validation.payload,
    editingObservationId,
    guard: {
      saveSeq: nextSaveSeq,
      contextKey: state.contextKey,
      editingObservationId,
    },
  };
}

export function applyObservationSaved(
  state: ObservationsUiState,
  saved: LearningObservation,
  guard: ObservationSaveGuard,
): ObservationsUiState {
  if (
    state.contextKey !== guard.contextKey ||
    state.saveSeq !== guard.saveSeq ||
    state.editingObservationId !== guard.editingObservationId
  ) {
    return state;
  }

  return {
    ...state,
    editorOpen: false,
    editingObservationId: null,
    editingKind: null,
    editorDraft: emptyObservationEditDraft(),
    isSavingObservation: false,
    saveSeq: state.saveSeq + 1,
    editorError: null,
    error: null,
    notice: `Updated "${saved.title}".`,
  };
}

export function applyObservationSaveFailed(
  state: ObservationsUiState,
  errorMessage: string,
  guard: ObservationSaveGuard,
): ObservationsUiState {
  if (
    state.contextKey !== guard.contextKey ||
    state.saveSeq !== guard.saveSeq ||
    state.editingObservationId !== guard.editingObservationId
  ) {
    return state;
  }

  return {
    ...state,
    isSavingObservation: false,
    editorError: errorMessage,
  };
}

export function openObservationEvidencePanel(
  state: ObservationsUiState,
  observationId: string,
): { nextState: ObservationsUiState; guard: ObservationEvidenceLoadGuard } {
  const nextLoadSeq = state.evidenceLoadSeq + 1;
  return {
    nextState: {
      ...state,
      evidenceObservationId: observationId,
      evidenceItems: [],
      isLoadingEvidence: true,
      evidenceLoadSeq: nextLoadSeq,
      evidenceError: null,
      pendingDeleteId: null,
    },
    guard: {
      evidenceLoadSeq: nextLoadSeq,
      contextKey: state.contextKey,
      observationId,
    },
  };
}

export function closeObservationEvidencePanel(
  state: ObservationsUiState,
): ObservationsUiState {
  return {
    ...state,
    evidenceObservationId: null,
    evidenceItems: [],
    isLoadingEvidence: false,
    evidenceLoadSeq: state.evidenceLoadSeq + 1,
    evidenceError: null,
  };
}

function matchesEvidenceLoadGuard(
  state: ObservationsUiState,
  guard: ObservationEvidenceLoadGuard,
): boolean {
  return (
    state.contextKey === guard.contextKey &&
    state.evidenceObservationId === guard.observationId &&
    state.evidenceLoadSeq === guard.evidenceLoadSeq
  );
}

export function applyEvidenceLoaded(
  state: ObservationsUiState,
  items: readonly LearningObservationEvidence[],
  guard: ObservationEvidenceLoadGuard,
): ObservationsUiState {
  if (!matchesEvidenceLoadGuard(state, guard)) {
    return state;
  }

  return {
    ...state,
    evidenceItems: [...items],
    isLoadingEvidence: false,
    evidenceError: null,
  };
}

export function applyEvidenceLoadFailed(
  state: ObservationsUiState,
  errorMessage: string,
  guard: ObservationEvidenceLoadGuard,
): ObservationsUiState {
  if (!matchesEvidenceLoadGuard(state, guard)) {
    return state;
  }

  return {
    ...state,
    isLoadingEvidence: false,
    evidenceError: errorMessage,
  };
}
