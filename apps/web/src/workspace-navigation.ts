import type {
  LearningIntelligenceSnapshot,
  LearningPracticeRecommendation,
  VocabularyReviewCardState,
} from "@mypersonaltutor/shared";
import type {
  MicPermissionState,
  VoiceConnectionState,
} from "./realtime-client";

export const WORKSPACE_IDS = [
  "practice",
  "progress",
  "vocabulary",
  "settings",
] as const;

export type WorkspaceId = (typeof WORKSPACE_IDS)[number];

export interface WorkspaceMetadata {
  readonly id: WorkspaceId;
  readonly label: string;
  readonly shortLabel: string;
}

export const WORKSPACE_DEFINITIONS: readonly WorkspaceMetadata[] = [
  { id: "practice", label: "Practice", shortLabel: "Practice" },
  { id: "progress", label: "Progress", shortLabel: "Progress" },
  { id: "vocabulary", label: "Vocabulary", shortLabel: "Vocabulary" },
  { id: "settings", label: "Settings & Data", shortLabel: "Settings" },
];

export type MobileTranscriptView = "both" | "tutor" | "user";

export interface WorkspaceNavigationState {
  readonly activeWorkspace: WorkspaceId;
  readonly mobileTranscriptView: MobileTranscriptView;
}

export type WorkspaceNavigationListener = (
  state: WorkspaceNavigationState,
  previousWorkspace: WorkspaceId,
) => void;

/**
 * Lightweight workspace navigation state manager.
 *
 * Keeps all workspace DOM panels mounted (toggling `hidden`) so navigating
 * between Practice, Progress, Vocabulary, and Settings & Data never destroys
 * or disconnects an active Realtime voice session or clears live transcripts.
 */
export class WorkspaceNavigationController {
  private state: WorkspaceNavigationState;
  private readonly listeners = new Set<WorkspaceNavigationListener>();

  constructor(initialWorkspace: WorkspaceId = "practice") {
    this.state = {
      activeWorkspace: initialWorkspace,
      mobileTranscriptView: "both",
    };
  }

  getState(): WorkspaceNavigationState {
    return this.state;
  }

  getActiveWorkspace(): WorkspaceId {
    return this.state.activeWorkspace;
  }

  subscribe(listener: WorkspaceNavigationListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  navigate(target: WorkspaceId): boolean {
    if (this.state.activeWorkspace === target) {
      return false;
    }
    const previous = this.state.activeWorkspace;
    this.state = {
      ...this.state,
      activeWorkspace: target,
    };
    for (const listener of this.listeners) {
      listener(this.state, previous);
    }
    return true;
  }

  setMobileTranscriptView(view: MobileTranscriptView): boolean {
    if (this.state.mobileTranscriptView === view) {
      return false;
    }
    const previous = this.state.activeWorkspace;
    this.state = {
      ...this.state,
      mobileTranscriptView: view,
    };
    for (const listener of this.listeners) {
      listener(this.state, previous);
    }
    return true;
  }
}

/**
 * Returns true when an active voice session banner should be displayed above
 * the current workspace so the learner always sees the live session and has
 * one-click return to Practice.
 */
export function shouldShowActiveSessionBanner(
  activeWorkspace: WorkspaceId,
  isVoiceActive: boolean,
): boolean {
  return isVoiceActive && activeWorkspace !== "practice";
}

/** Learner-facing voice connection state text (no raw snake_case strings). */
export function formatVoiceConnectionLabel(state: VoiceConnectionState): string {
  switch (state) {
    case "idle":
      return "Ready to practice";
    case "requesting_credentials":
      return "Preparing session…";
    case "connecting":
      return "Connecting to tutor…";
    case "connected":
      return "Connected";
    case "listening":
      return "Listening to you";
    case "tutor_speaking":
      return "Tutor speaking";
    case "reconnecting":
      return "Reconnecting…";
    case "disconnected":
      return "Session ended";
    case "error":
      return "Connection issue";
  }
}

/** Learner-facing microphone status text. */
export function formatVoiceMicLabel(state: MicPermissionState): string {
  switch (state) {
    case "granted":
      return "Microphone ready";
    case "denied":
      return "Microphone blocked";
    case "prompt":
      return "Microphone permission needed";
    case "unavailable":
      return "Microphone unavailable";
    case "unknown":
      return "Microphone not checked";
  }
}

/**
 * Concise, restrained microphone permission announcement for screen readers.
 *
 * - Never announces the initial `unknown` state.
 * - Suppresses redundant identical transitions (`previousState === state`).
 * - Prioritizes actionable permission states (`prompt`, `denied`, `unavailable`).
 * - Announces `granted` when recovering from an actionable/blocked state so
 *   learners know the microphone is now usable without adding noise on page load.
 */
export function formatVoiceMicAnnouncement(
  state: MicPermissionState,
  previousState?: MicPermissionState,
): string | null {
  if (state === "unknown" || state === previousState) {
    return null;
  }
  switch (state) {
    case "prompt":
      return "Microphone permission is needed to start voice practice.";
    case "denied":
      return "Microphone access is blocked. Allow microphone permission in your browser to practice by voice.";
    case "unavailable":
      return "No microphone is available for voice practice.";
    case "granted":
      if (
        previousState === "prompt" ||
        previousState === "denied" ||
        previousState === "unavailable"
      ) {
        return "Microphone is ready for voice practice.";
      }
      return null;
  }
}

export type WorkspaceEscapeSurfaceId =
  | "discard_pending_finalization"
  | "practice_vocab_drawer"
  | "observation_evidence_panel"
  | "observation_form"
  | "session_reflection_form"
  | "vocabulary_form"
  | "delete_all_data_confirm";

export const WORKSPACE_ESCAPE_SURFACE_OWNERS: Readonly<
  Record<WorkspaceEscapeSurfaceId, WorkspaceId>
> = Object.freeze({
  discard_pending_finalization: "practice",
  practice_vocab_drawer: "practice",
  observation_evidence_panel: "progress",
  observation_form: "progress",
  session_reflection_form: "progress",
  vocabulary_form: "vocabulary",
  delete_all_data_confirm: "settings",
});

export interface WorkspaceEscapeSurface {
  readonly id: WorkspaceEscapeSurfaceId;
  readonly workspace: WorkspaceId;
  readonly isOpen: () => boolean;
  readonly dismiss: () => void;
}

export interface WorkspaceEscapeResult {
  readonly handled: boolean;
  readonly dismissedSurfaceId: WorkspaceEscapeSurfaceId | null;
}

/**
 * Dismisses at most one topmost open surface owned by `activeWorkspace`.
 * Surfaces belonging to inactive workspaces are ignored so hidden mounted
 * editors/drawers never intercept Escape or restore focus into hidden DOM.
 */
export function dispatchWorkspaceEscape(
  activeWorkspace: WorkspaceId,
  surfaces: readonly WorkspaceEscapeSurface[],
): WorkspaceEscapeResult {
  for (const surface of surfaces) {
    if (surface.workspace !== activeWorkspace) {
      continue;
    }
    if (surface.isOpen()) {
      surface.dismiss();
      return {
        handled: true,
        dismissedSurfaceId: surface.id,
      };
    }
  }
  return {
    handled: false,
    dismissedSurfaceId: null,
  };
}

/**
 * Concise, restrained status announcement for screen readers on meaningful
 * voice lifecycle transitions. Returns `null` when no announcement is needed.
 */
export function formatVoiceStatusAnnouncement(
  state: VoiceConnectionState,
  targetLanguage?: string | null,
): string | null {
  const languageSuffix = targetLanguage?.trim()
    ? ` (${targetLanguage.trim()})`
    : "";
  switch (state) {
    case "requesting_credentials":
      return `Starting voice session${languageSuffix}.`;
    case "listening":
      return `Voice session active${languageSuffix}. Listening.`;
    case "tutor_speaking":
      return "Tutor is speaking.";
    case "disconnected":
      return "Voice session ended.";
    case "error":
      return "Voice session encountered a connection error.";
    case "idle":
    case "connecting":
    case "connected":
    case "reconnecting":
      return null;
  }
}

/** Format learner-friendly review card stage instead of raw SRS internals. */
export function formatReviewCardStageLabel(
  cardState: VocabularyReviewCardState,
  repetitions: number,
): string {
  const reviewCountText =
    repetitions === 0
      ? "First review"
      : repetitions === 1
        ? "1 completed review"
        : `${repetitions} completed reviews`;
  switch (cardState) {
    case "new":
      return `New word · ${reviewCountText}`;
    case "learning":
      return `Learning · ${reviewCountText}`;
    case "relearning":
      return `Needs reinforcement · ${reviewCountText}`;
    case "review":
      return `In review · ${reviewCountText}`;
  }
}

const RECURRING_ERROR_ID_PREFIX = "rec:recurring_error_practice:";
const STRENGTH_EXTENSION_ID_PREFIX = "rec:strength_extension:";

/**
 * Deterministically extract and validate a source observation ID encoded in a
 * `LearningPracticeRecommendation.id` against the snapshot's active
 * observations. Never infers relationships by matching display titles.
 */
export function parseVerifiedRecommendationObservationId(
  recommendation: LearningPracticeRecommendation,
  snapshot: LearningIntelligenceSnapshot,
): string | null {
  if (
    recommendation.kind === "recurring_error_practice" &&
    recommendation.id.startsWith(RECURRING_ERROR_ID_PREFIX)
  ) {
    const candidateId = recommendation.id
      .slice(RECURRING_ERROR_ID_PREFIX.length)
      .trim();
    if (
      candidateId.length > 0 &&
      snapshot.observations.recurringErrors.some((obs) => obs.id === candidateId)
    ) {
      return candidateId;
    }
    return null;
  }

  if (
    recommendation.kind === "strength_extension" &&
    recommendation.id.startsWith(STRENGTH_EXTENSION_ID_PREFIX)
  ) {
    const candidateId = recommendation.id
      .slice(STRENGTH_EXTENSION_ID_PREFIX.length)
      .trim();
    if (
      candidateId.length > 0 &&
      snapshot.observations.demonstratedStrengths.some(
        (obs) => obs.id === candidateId,
      )
    ) {
      return candidateId;
    }
    return null;
  }

  return null;
}

export type RecommendationNavigationAction =
  | {
      readonly kind: "open_vocabulary_review";
      readonly label: string;
    }
  | {
      readonly kind: "open_observation";
      readonly observationId: string;
      readonly label: string;
    }
  | {
      readonly kind: "open_observations_section";
      readonly label: string;
    }
  | {
      readonly kind: "open_practice";
      readonly label: string;
    };

/**
 * Resolve a safe, existing-capability navigation action for a recommendation.
 * Never fabricates backend mutations or unreliable title-matched links.
 */
export function resolveRecommendationAction(
  recommendation: LearningPracticeRecommendation,
  snapshot: LearningIntelligenceSnapshot,
  surface: "practice" | "progress" = "progress",
): RecommendationNavigationAction {
  if (recommendation.kind === "vocabulary_recall") {
    return {
      kind: "open_vocabulary_review",
      label: "Start vocabulary review",
    };
  }

  const verifiedObservationId = parseVerifiedRecommendationObservationId(
    recommendation,
    snapshot,
  );

  if (recommendation.kind === "recurring_error_practice") {
    if (verifiedObservationId) {
      return {
        kind: "open_observation",
        observationId: verifiedObservationId,
        label:
          surface === "practice" ? "Inspect in Progress" : "View observation",
      };
    }
    return {
      kind: "open_observations_section",
      label: "View observations",
    };
  }

  // strength_extension
  if (surface === "progress") {
    if (verifiedObservationId) {
      return {
        kind: "open_observation",
        observationId: verifiedObservationId,
        label: "View observation",
      };
    }
    return {
      kind: "open_practice",
      label: "Continue in Practice",
    };
  }

  if (verifiedObservationId) {
    return {
      kind: "open_observation",
      observationId: verifiedObservationId,
      label: "Inspect in Progress",
    };
  }
  return {
    kind: "open_observations_section",
    label: "View in Progress",
  };
}
