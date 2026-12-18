import {
  INITIAL_LEARNING_PATH_LANGUAGES,
  type LearningPath,
  type RealtimeModel,
} from "@mypersonaltutor/shared";

const INITIAL_LANGUAGE_KEYS = new Set<string>(
  INITIAL_LEARNING_PATH_LANGUAGES.map((language) => language.toLowerCase()),
);

/** Returns true when a learning path is one of the default initial target languages (English or Portuguese). */
export function isInitialPathLanguage(targetLanguage: string): boolean {
  return INITIAL_LANGUAGE_KEYS.has(targetLanguage.trim().toLowerCase());
}

/** Build a clear user-facing label for a learning path button or selector option. */
export function formatLearningPathLabel(path: LearningPath): string {
  const legacySuffix = isInitialPathLanguage(path.targetLanguage)
    ? ""
    : " · Legacy";
  const levelSuffix = path.cefrLevel ? ` (${path.cefrLevel})` : " (Set CEFR)";
  return `${path.targetLanguage}${legacySuffix}${levelSuffix}`;
}

/** Build the header indicator string for the active learning path and learner support language. */
export function formatActiveLanguageIndicator(
  path: LearningPath | null,
  supportLanguage: string | null | undefined,
): string {
  const support = supportLanguage?.trim() || "—";
  if (!path) {
    return `Target: — · Support: ${support}`;
  }
  const levelText = path.cefrLevel ?? "CEFR needed";
  return `Target: ${path.targetLanguage} (${levelText}) · Support: ${support}`;
}

/** Validate whether a voice practice session can start for the selected learning path. */
export function canStartSessionForPath(
  path: LearningPath | null,
): { ok: true } | { ok: false; reason: string } {
  if (!path) {
    return {
      ok: false,
      reason: "Select a learning path before starting a conversation.",
    };
  }
  if (path.cefrLevel === null) {
    return {
      ok: false,
      reason: `Select and save a CEFR level for ${path.targetLanguage} before starting a conversation.`,
    };
  }
  return { ok: true };
}

export interface CapturedVoiceSessionContext {
  readonly learnerId: string;
  readonly learningPathId: string;
  readonly scenario: string;
  readonly model: RealtimeModel;
}

export interface CaptureVoiceSessionContextInput {
  learnerId: string | null;
  path: LearningPath | null;
  scenario: string;
  model: RealtimeModel;
}

export type CaptureVoiceSessionContextResult =
  | { ok: true; context: CapturedVoiceSessionContext }
  | { ok: false; reason: string; focusCefr?: boolean };

/**
 * Validate active learner and learning-path ownership and return a frozen
 * session context snapshot before any async credential or WebRTC calls start.
 */
export function captureVoiceSessionContext(
  input: CaptureVoiceSessionContextInput,
): CaptureVoiceSessionContextResult {
  if (!input.learnerId) {
    return {
      ok: false,
      reason: "Save or select a learner profile before starting a conversation.",
    };
  }

  const startCheck = canStartSessionForPath(input.path);
  if (!startCheck.ok || !input.path) {
    return {
      ok: false,
      reason: startCheck.ok
        ? "Select a learning path before starting a conversation."
        : startCheck.reason,
      ...(input.path && input.path.cefrLevel === null ? { focusCefr: true } : {}),
    };
  }

  if (input.path.learnerId !== input.learnerId) {
    return {
      ok: false,
      reason:
        "The selected learning path does not belong to the active learner profile. Re-select the learner and try again.",
    };
  }

  return {
    ok: true,
    context: Object.freeze({
      learnerId: input.learnerId,
      learningPathId: input.path.id,
      scenario: input.scenario,
      model: input.model,
    }),
  };
}

/** Immutably replace a single learning path without mutating sibling paths. */
export function replaceLearningPath(
  paths: readonly LearningPath[],
  updated: LearningPath,
): LearningPath[] {
  return paths.map((path) => (path.id === updated.id ? { ...updated } : path));
}

/** Choose the active learning path ID while preserving the user's current selection when still present. */
export function pickActiveLearningPathId(
  paths: readonly LearningPath[],
  preferredId?: string | null,
): string | null {
  if (preferredId && paths.some((path) => path.id === preferredId)) {
    return preferredId;
  }
  return paths[0]?.id ?? null;
}
