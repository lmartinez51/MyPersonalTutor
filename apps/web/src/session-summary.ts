import type {
  PracticeSession,
  PracticeSessionStatus,
  PracticeSessionSummary,
  UpsertPracticeSessionSummaryRequest,
} from "@mypersonaltutor/shared";

export const SESSION_SUMMARY_MAX_LENGTH = 2000;
export const SESSION_SUMMARY_OPTIONAL_MAX_LENGTH = 1500;

export interface SessionSummaryDraft {
  summary: string;
  strengths: string;
  corrections: string;
  nextSessionFocus: string;
}

export type SessionSummaryTarget = Pick<
  PracticeSession,
  "id" | "topic" | "targetLanguage" | "status"
>;

export interface SessionSummaryLoadGuard {
  loadSeq: number;
  sessionId: string;
  contextKey: string | null;
}

export interface SessionSummarySaveGuard {
  saveSeq: number;
  sessionId: string;
  contextKey: string | null;
}

export interface SessionSummaryEditorState {
  contextKey: string | null;
  isOpen: boolean;
  session: SessionSummaryTarget | null;
  draft: SessionSummaryDraft;
  isLoading: boolean;
  isSaving: boolean;
  loadSeq: number;
  saveSeq: number;
  error: string | null;
  notice: string | null;
}

export type SessionSummaryValidationResult =
  | {
      ok: true;
      payload: UpsertPracticeSessionSummaryRequest;
    }
  | {
      ok: false;
      error: string;
    };

export type OpenSessionSummaryResult =
  | {
      allowed: true;
      nextState: SessionSummaryEditorState;
      url: string;
      guard: SessionSummaryLoadGuard;
    }
  | {
      allowed: false;
      nextState: SessionSummaryEditorState;
    };

export type BeginSessionSummarySaveResult =
  | {
      allowed: true;
      nextState: SessionSummaryEditorState;
      url: string;
      payload: UpsertPracticeSessionSummaryRequest;
      guard: SessionSummarySaveGuard;
    }
  | {
      allowed: false;
      nextState: SessionSummaryEditorState;
    };

export function emptySessionSummaryDraft(): SessionSummaryDraft {
  return {
    summary: "",
    strengths: "",
    corrections: "",
    nextSessionFocus: "",
  };
}

export function buildSessionSummaryContextKey(
  learnerId: string | null,
  learningPathId: string | null,
): string | null {
  if (!learnerId || !learningPathId) {
    return null;
  }
  return `${learnerId}:${learningPathId}`;
}

export function isSessionEligibleForReflection(
  session: Pick<{ status: PracticeSessionStatus }, "status">,
): boolean {
  return session.status === "completed" || session.status === "cancelled";
}

export function buildSessionSummaryUrl(sessionId: string): string {
  return `/api/sessions/${sessionId}/summary`;
}

export function draftFromSessionSummary(
  summary: PracticeSessionSummary | null,
): SessionSummaryDraft {
  if (!summary) {
    return emptySessionSummaryDraft();
  }
  return {
    summary: summary.summary,
    strengths: summary.strengths,
    corrections: summary.corrections,
    nextSessionFocus: summary.nextSessionFocus,
  };
}

export function validateSessionSummaryDraft(
  draft: SessionSummaryDraft,
): SessionSummaryValidationResult {
  const trimmedSummary = draft.summary.trim();
  if (trimmedSummary.length === 0) {
    return {
      ok: false,
      error: "Please write what you practiced and learned before saving.",
    };
  }
  if (draft.summary.length > SESSION_SUMMARY_MAX_LENGTH) {
    return {
      ok: false,
      error: `Summary must be ${SESSION_SUMMARY_MAX_LENGTH} characters or fewer.`,
    };
  }
  if (draft.strengths.length > SESSION_SUMMARY_OPTIONAL_MAX_LENGTH) {
    return {
      ok: false,
      error: `Strengths must be ${SESSION_SUMMARY_OPTIONAL_MAX_LENGTH} characters or fewer.`,
    };
  }
  if (draft.corrections.length > SESSION_SUMMARY_OPTIONAL_MAX_LENGTH) {
    return {
      ok: false,
      error: `Corrections must be ${SESSION_SUMMARY_OPTIONAL_MAX_LENGTH} characters or fewer.`,
    };
  }
  if (draft.nextSessionFocus.length > SESSION_SUMMARY_OPTIONAL_MAX_LENGTH) {
    return {
      ok: false,
      error: `Next session focus must be ${SESSION_SUMMARY_OPTIONAL_MAX_LENGTH} characters or fewer.`,
    };
  }

  return {
    ok: true,
    payload: {
      summary: trimmedSummary,
      strengths: draft.strengths.trim(),
      corrections: draft.corrections.trim(),
      nextSessionFocus: draft.nextSessionFocus.trim(),
    },
  };
}

export function createInitialSessionSummaryState(
  contextKey: string | null = null,
): SessionSummaryEditorState {
  return {
    contextKey,
    isOpen: false,
    session: null,
    draft: emptySessionSummaryDraft(),
    isLoading: false,
    isSaving: false,
    loadSeq: 0,
    saveSeq: 0,
    error: null,
    notice: null,
  };
}

/**
 * Reset the reflection editor when switching learners or learning paths.
 * Monotonically advances both sequence counters so any in-flight GET or PUT
 * response from the prior context is ignored.
 */
export function resetSessionSummaryForContext(
  state: SessionSummaryEditorState,
  contextKey: string | null,
): SessionSummaryEditorState {
  return {
    contextKey,
    isOpen: false,
    session: null,
    draft: emptySessionSummaryDraft(),
    isLoading: false,
    isSaving: false,
    loadSeq: state.loadSeq + 1,
    saveSeq: state.saveSeq + 1,
    error: null,
    notice: null,
  };
}

export function openSessionSummaryEditor(
  state: SessionSummaryEditorState,
  session: SessionSummaryTarget,
  contextKey: string | null,
): OpenSessionSummaryResult {
  if (!isSessionEligibleForReflection(session)) {
    return {
      allowed: false,
      nextState: state,
    };
  }

  const nextLoadSeq = state.loadSeq + 1;
  const nextSaveSeq = state.saveSeq + 1;
  const nextState: SessionSummaryEditorState = {
    contextKey,
    isOpen: true,
    session: {
      id: session.id,
      topic: session.topic,
      targetLanguage: session.targetLanguage,
      status: session.status,
    },
    draft: emptySessionSummaryDraft(),
    isLoading: true,
    isSaving: false,
    loadSeq: nextLoadSeq,
    saveSeq: nextSaveSeq,
    error: null,
    notice: null,
  };

  return {
    allowed: true,
    nextState,
    url: buildSessionSummaryUrl(session.id),
    guard: {
      loadSeq: nextLoadSeq,
      sessionId: session.id,
      contextKey,
    },
  };
}

function matchesLoadGuard(
  state: SessionSummaryEditorState,
  guard: SessionSummaryLoadGuard,
): boolean {
  return (
    state.isOpen &&
    state.loadSeq === guard.loadSeq &&
    state.session?.id === guard.sessionId &&
    state.contextKey === guard.contextKey
  );
}

function matchesSaveGuard(
  state: SessionSummaryEditorState,
  guard: SessionSummarySaveGuard,
): boolean {
  return (
    state.isOpen &&
    state.saveSeq === guard.saveSeq &&
    state.session?.id === guard.sessionId &&
    state.contextKey === guard.contextKey
  );
}

export function applySessionSummaryLoaded(
  state: SessionSummaryEditorState,
  summary: PracticeSessionSummary | null,
  guard: SessionSummaryLoadGuard,
): SessionSummaryEditorState {
  if (!matchesLoadGuard(state, guard)) {
    return state;
  }

  return {
    ...state,
    draft: draftFromSessionSummary(summary),
    isLoading: false,
    error: null,
    notice: null,
  };
}

export function applySessionSummaryLoadFailed(
  state: SessionSummaryEditorState,
  errorMessage: string,
  guard: SessionSummaryLoadGuard,
): SessionSummaryEditorState {
  if (!matchesLoadGuard(state, guard)) {
    return state;
  }

  return {
    ...state,
    isLoading: false,
    error: errorMessage,
    notice: null,
  };
}

export function beginSessionSummarySave(
  state: SessionSummaryEditorState,
  draft: SessionSummaryDraft,
): BeginSessionSummarySaveResult {
  if (!state.isOpen || !state.session || state.isLoading || state.isSaving) {
    return {
      allowed: false,
      nextState: state,
    };
  }

  const copiedDraft: SessionSummaryDraft = {
    summary: draft.summary,
    strengths: draft.strengths,
    corrections: draft.corrections,
    nextSessionFocus: draft.nextSessionFocus,
  };

  const validation = validateSessionSummaryDraft(copiedDraft);
  if (!validation.ok) {
    return {
      allowed: false,
      nextState: {
        ...state,
        draft: copiedDraft,
        error: validation.error,
        notice: null,
      },
    };
  }

  const nextSaveSeq = state.saveSeq + 1;
  const nextState: SessionSummaryEditorState = {
    ...state,
    draft: copiedDraft,
    isSaving: true,
    saveSeq: nextSaveSeq,
    error: null,
    notice: null,
  };

  return {
    allowed: true,
    nextState,
    url: buildSessionSummaryUrl(state.session.id),
    payload: validation.payload,
    guard: {
      saveSeq: nextSaveSeq,
      sessionId: state.session.id,
      contextKey: state.contextKey,
    },
  };
}

export function applySessionSummarySaved(
  state: SessionSummaryEditorState,
  saved: PracticeSessionSummary,
  guard: SessionSummarySaveGuard,
): SessionSummaryEditorState {
  if (!matchesSaveGuard(state, guard) || saved.sessionId !== guard.sessionId) {
    return state;
  }

  return {
    ...state,
    isOpen: false,
    session: null,
    draft: emptySessionSummaryDraft(),
    isLoading: false,
    isSaving: false,
    loadSeq: state.loadSeq + 1,
    saveSeq: state.saveSeq + 1,
    error: null,
    notice: "Reflection saved successfully.",
  };
}

export function applySessionSummarySaveFailed(
  state: SessionSummaryEditorState,
  errorMessage: string,
  guard: SessionSummarySaveGuard,
): SessionSummaryEditorState {
  if (!matchesSaveGuard(state, guard)) {
    return state;
  }

  return {
    ...state,
    isSaving: false,
    error: errorMessage,
    notice: null,
  };
}

export function closeSessionSummaryEditor(
  state: SessionSummaryEditorState,
): SessionSummaryEditorState {
  return {
    ...state,
    isOpen: false,
    session: null,
    draft: emptySessionSummaryDraft(),
    isLoading: false,
    isSaving: false,
    loadSeq: state.loadSeq + 1,
    saveSeq: state.saveSeq + 1,
    error: null,
    notice: null,
  };
}
