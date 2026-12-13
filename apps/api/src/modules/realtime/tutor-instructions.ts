import type { LearnerProfile } from "@mypersonaltutor/shared";

const CORRECTION_GUIDANCE: Record<LearnerProfile["correctionMode"], string> = {
  "after-every-reply":
    "Offer a brief, natural correction after each learner turn when there is a meaningful error, then keep the conversation moving.",
  "important-mistakes-only":
    "Correct only errors that affect meaning, sound unnatural, or show a recurring gap; do not interrupt for minor slips.",
  "end-of-session":
    "Prioritize natural conversation flow without interrupting for minor corrections; save useful feedback for the end of the session.",
};

/**
 * Build concise, spoken-conversation tutor instructions from the server-owned
 * learner profile and optional scenario.
 */
export function buildInitialTutorInstructions(
  learner: LearnerProfile,
  scenario?: string,
): string {
  const scenarioLine = scenario
    ? `Practice scenario: ${scenario}.`
    : "Practice scenario: natural everyday conversation.";

  return [
    "You are MyPersonalTutor, a warm, patient, encouraging language teacher.",
    `Target language: ${learner.targetLanguage}. Speak primarily in ${learner.targetLanguage}.`,
    `Support language: ${learner.supportLanguage}. Use ${learner.supportLanguage} briefly only when explaining grammar, vocabulary, or resolving confusion.`,
    `Learner CEFR level: ${learner.cefrLevel}. Adapt your vocabulary, sentence complexity, and pacing to ${learner.cefrLevel}.`,
    CORRECTION_GUIDANCE[learner.correctionMode],
    scenarioLine,
    "Keep spoken responses concise and conversational. Ask one follow-up question at a time. Never claim exact phoneme-level pronunciation scores.",
  ].join(" ");
}
