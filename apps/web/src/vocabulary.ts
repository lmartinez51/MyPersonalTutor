import type { VocabularyPartOfSpeech } from "@mypersonaltutor/shared";

export const VOCABULARY_TERM_MAX_LENGTH = 120;
export const VOCABULARY_MEANING_MAX_LENGTH = 500;
export const VOCABULARY_TEXT_MAX_LENGTH = 1000;

export interface TranscriptProvenanceContext {
  learnerId: string;
  learnerDisplayName: string;
  learningPathId: string;
  targetLanguage: string;
  sessionId: string | null;
}

export interface VocabularyCaptureInput {
  messageText: string;
  selectedText: string | null;
  transcriptContext: TranscriptProvenanceContext | null;
  activeLearnerId: string | null;
  activeLearningPathId: string | null;
}

export type VocabularyCaptureResult =
  | {
      ok: true;
      prefill: {
        term: string;
        exampleSentence: string;
        sourceSessionId: string | null;
        warning: string | null;
      };
    }
  | {
      ok: false;
      reason: string;
    };

export interface SelectionRangeLike {
  startContainer: Node;
  endContainer: Node;
  toString(): string;
}

export interface SelectionLike {
  isCollapsed: boolean;
  rangeCount: number;
  getRangeAt(index: number): SelectionRangeLike;
}

export interface ElementContainsLike {
  contains(node: Node | null): boolean;
}

/**
 * Extract selected text only when the selection starts and ends strictly inside
 * the specified tutor message text element.
 */
export function extractSelectionWithinElement(
  selection: SelectionLike | null | undefined,
  container: ElementContainsLike,
): string | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }

  let range: SelectionRangeLike;
  try {
    range = selection.getRangeAt(0);
  } catch {
    return null;
  }

  if (
    !container.contains(range.startContainer) ||
    !container.contains(range.endContainer)
  ) {
    return null;
  }

  const trimmed = range.toString().normalize("NFC").trim().replace(/\s+/g, " ");
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Build a safe, learner-confirmed prefill for capturing vocabulary from a tutor
 * transcript message, enforcing that the active learner and learning path match
 * the transcript's originating context and never silently truncating text.
 */
export function buildVocabularyCapturePrefill(
  input: VocabularyCaptureInput,
): VocabularyCaptureResult {
  if (!input.transcriptContext) {
    return {
      ok: false,
      reason:
        "No active transcript context is available. Start a conversation first or add vocabulary manually.",
    };
  }

  if (
    input.transcriptContext.learnerId !== input.activeLearnerId ||
    input.transcriptContext.learningPathId !== input.activeLearningPathId
  ) {
    return {
      ok: false,
      reason: `This transcript belongs to ${input.transcriptContext.targetLanguage} (${input.transcriptContext.learnerDisplayName}). Switch back to that learner and learning path before saving vocabulary from it.`,
    };
  }

  const term = input.selectedText
    ? input.selectedText.normalize("NFC").trim().replace(/\s+/g, " ")
    : "";
  const exampleSentence = input.messageText.normalize("NFC").trim();

  const warnings: string[] = [];
  if (term.length > VOCABULARY_TERM_MAX_LENGTH) {
    warnings.push(
      `Selected term is ${term.length} characters (maximum ${VOCABULARY_TERM_MAX_LENGTH}). Shorten it before saving.`,
    );
  }
  if (exampleSentence.length > VOCABULARY_TEXT_MAX_LENGTH) {
    warnings.push(
      `Tutor message is ${exampleSentence.length} characters (maximum ${VOCABULARY_TEXT_MAX_LENGTH} for example sentence). Edit it before saving.`,
    );
  }

  return {
    ok: true,
    prefill: {
      term,
      exampleSentence,
      sourceSessionId: input.transcriptContext.sessionId,
      warning: warnings.length > 0 ? warnings.join(" ") : null,
    },
  };
}

export interface VocabularyFormDraft {
  term: string;
  meaning: string;
  exampleSentence: string;
  exampleTranslation: string;
  notes: string;
}

/** Validate vocabulary form input client-side without truncating user text. */
export function validateVocabularyFormDraft(
  draft: VocabularyFormDraft,
): string | null {
  const cleanedTerm = draft.term.normalize("NFC").trim().replace(/\s+/g, " ");
  if (cleanedTerm.length === 0) {
    return "Enter a word or phrase for the term.";
  }
  if (cleanedTerm.length > VOCABULARY_TERM_MAX_LENGTH) {
    return `Term is ${cleanedTerm.length} characters (maximum ${VOCABULARY_TERM_MAX_LENGTH}).`;
  }

  const cleanedMeaning = draft.meaning.normalize("NFC").trim();
  if (cleanedMeaning.length === 0) {
    return "Enter the meaning or translation.";
  }
  if (cleanedMeaning.length > VOCABULARY_MEANING_MAX_LENGTH) {
    return `Meaning is ${cleanedMeaning.length} characters (maximum ${VOCABULARY_MEANING_MAX_LENGTH}).`;
  }

  const cleanedExample = draft.exampleSentence.normalize("NFC").trim();
  if (cleanedExample.length > VOCABULARY_TEXT_MAX_LENGTH) {
    return `Example sentence is ${cleanedExample.length} characters (maximum ${VOCABULARY_TEXT_MAX_LENGTH}). Shorten it before saving.`;
  }

  const cleanedExampleTranslation = draft.exampleTranslation
    .normalize("NFC")
    .trim();
  if (cleanedExampleTranslation.length > VOCABULARY_TEXT_MAX_LENGTH) {
    return `Example translation is ${cleanedExampleTranslation.length} characters (maximum ${VOCABULARY_TEXT_MAX_LENGTH}).`;
  }

  const cleanedNotes = draft.notes.normalize("NFC").trim();
  if (cleanedNotes.length > VOCABULARY_TEXT_MAX_LENGTH) {
    return `Notes are ${cleanedNotes.length} characters (maximum ${VOCABULARY_TEXT_MAX_LENGTH}).`;
  }

  return null;
}

export interface VocabularyUiLabels {
  heading: string;
  meaningLabel: string;
  exampleLabel: string;
  exampleTranslationLabel: string;
}

/** Build context-aware labels for the vocabulary section and form fields. */
export function buildVocabularyLabels(
  targetLanguage: string | null | undefined,
  supportLanguage: string | null | undefined,
): VocabularyUiLabels {
  const target = targetLanguage?.trim();
  const support = supportLanguage?.trim();

  return {
    heading: target ? `3. Vocabulary — ${target}` : "3. Vocabulary",
    meaningLabel: support ? `Meaning (${support})` : "Meaning (support language)",
    exampleLabel: target
      ? `Example sentence (${target}, optional)`
      : "Example sentence (optional)",
    exampleTranslationLabel: support
      ? `Example translation (${support}, optional)`
      : "Example translation (optional)",
  };
}

/** Format a part-of-speech enum value for display. */
export function formatPartOfSpeechLabel(
  partOfSpeech: VocabularyPartOfSpeech | null,
): string {
  if (!partOfSpeech) {
    return "";
  }
  return partOfSpeech.charAt(0).toUpperCase() + partOfSpeech.slice(1);
}
