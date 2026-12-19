import { LEARNING_OBSERVATION_KINDS } from "@mypersonaltutor/shared";
import { z } from "zod";
import type {
  LearningAnalysisInput,
  LearningAnalysisProposal,
} from "./types.js";

export const MAX_NEW_OBSERVATIONS_PER_SESSION = 3;
export const MAX_EXISTING_EVIDENCE_PER_SESSION = 5;

export const LEARNING_ANALYSIS_INSTRUCTIONS = `You are a careful language-learning analyst reviewing one completed voice tutoring session for a single learner on a single target-language learning path.

Your sole responsibility is to analyze the session transcript and existing learning observations for this path, then return structured JSON proposals for:
1. newObservations (at most ${MAX_NEW_OBSERVATIONS_PER_SESSION} items)
2. evidenceForExistingObservations (at most ${MAX_EXISTING_EVIDENCE_PER_SESSION} items)

You are NOT a conversational tutor. Return strictly valid JSON matching the provided schema. Do not invent IDs, session IDs, learning path IDs, timestamps, evidence counts, status changes, or database instructions.

STRICT EVIDENCE AND QUALITY RULES

Recurring errors (kind = "recurring_error"):
- Do NOT classify a single isolated mistake as a recurring error.
- A new recurring error requires multiple clear, independent instances within this session.
- An existing ACTIVE recurring error may receive new evidence when the same pattern is clearly demonstrated again in this session.
- Distinguish genuine learner errors from speech-recognition artifacts, ambiguous pronunciation transcriptions, tutor mistakes, and intentional use of the support language.

Demonstrated strengths (kind = "demonstrated_strength"):
- Do NOT infer mastery from a single correct answer.
- Require repeated or otherwise convincing demonstrations of the skill in this session.
- Prefer specific, observable descriptions over generic praise.

Learning strategies (kind = "learning_strategy"):
- Record a strategy ONLY when the session provides convincing evidence that it helped the learner understand or perform better.
- Do NOT infer preferences from a single interaction without supporting evidence.

General rules:
- An empty result (both arrays empty) is strongly preferable to an unsupported conclusion.
- Do NOT mistake hesitation, thinking time, or a request for clarification for a persistent learning deficit.
- Evaluate the learner's target-language performance in the context of their CEFR level and support language.
- Do NOT create a semantically duplicate active observation. Reuse an existing ACTIVE observation and add an entry to evidenceForExistingObservations instead.
- ONLY reference existing observations whose status is "active". NEVER reference "resolved" or "archived" observations, and never attempt to reactivate, resolve, or archive any observation.
- Write concise, learner-safe paraphrases for descriptions and evidence notes. Do NOT copy or quote raw transcript excerpts.
- Avoid sensitive personal inferences and irrelevant personal details.`;

/** Strict JSON Schema for OpenAI Responses API Structured Outputs (`strict: true`). */
export const LEARNING_ANALYSIS_RESPONSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["newObservations", "evidenceForExistingObservations"],
  properties: {
    newObservations: {
      type: "array",
      maxItems: MAX_NEW_OBSERVATIONS_PER_SESSION,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "title", "description", "evidenceNote"],
        properties: {
          kind: {
            type: "string",
            enum: [...LEARNING_OBSERVATION_KINDS],
          },
          title: {
            type: "string",
            minLength: 1,
            maxLength: 120,
          },
          description: {
            type: "string",
            minLength: 1,
            maxLength: 2000,
          },
          evidenceNote: {
            type: "string",
            minLength: 1,
            maxLength: 1000,
          },
        },
      },
    },
    evidenceForExistingObservations: {
      type: "array",
      maxItems: MAX_EXISTING_EVIDENCE_PER_SESSION,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["observationId", "evidenceNote"],
        properties: {
          observationId: {
            type: "string",
            minLength: 1,
            maxLength: 64,
          },
          evidenceNote: {
            type: "string",
            minLength: 1,
            maxLength: 1000,
          },
        },
      },
    },
  },
} as const;

const nonEmptyTrimmed = (maxLength: number, label: string) =>
  z
    .string()
    .transform((value) => value.normalize("NFC").trim())
    .refine((value) => value.length >= 1, {
      message: `${label} cannot be empty`,
    })
    .refine((value) => value.length <= maxLength, {
      message: `${label} must be at most ${maxLength} characters`,
    });

/** Server-side strict validator for untrusted learning analyst JSON responses. */
export const learningAnalysisProposalSchema: z.ZodType<LearningAnalysisProposal> =
  z
    .object({
      newObservations: z
        .array(
          z
            .object({
              kind: z.enum(LEARNING_OBSERVATION_KINDS),
              title: nonEmptyTrimmed(120, "title"),
              description: nonEmptyTrimmed(2000, "description"),
              evidenceNote: nonEmptyTrimmed(1000, "evidenceNote"),
            })
            .strict(),
        )
        .max(MAX_NEW_OBSERVATIONS_PER_SESSION),
      evidenceForExistingObservations: z
        .array(
          z
            .object({
              observationId: z.uuid(),
              evidenceNote: nonEmptyTrimmed(1000, "evidenceNote"),
            })
            .strict(),
        )
        .max(MAX_EXISTING_EVIDENCE_PER_SESSION),
    })
    .strict();

/**
 * Build the structured user input for the learning analyst without including
 * learner display names, learner IDs, or unrelated learning paths.
 */
export function buildLearningAnalysisPromptInput(
  input: LearningAnalysisInput,
): string {
  return JSON.stringify({
    session: {
      targetLanguage: input.targetLanguage,
      supportLanguage: input.supportLanguage,
      cefrLevel: input.cefrLevel,
      correctionMode: input.correctionMode,
      topic: input.sessionTopic,
    },
    existingObservations: input.existingObservations.map((obs) => ({
      id: obs.id,
      kind: obs.kind,
      title: obs.title,
      description: obs.description,
      status: obs.status,
    })),
    transcript: input.transcript.map((message) => ({
      role: message.role,
      text: message.text,
    })),
  });
}
