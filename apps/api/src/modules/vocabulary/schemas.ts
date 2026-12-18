import { VOCABULARY_PARTS_OF_SPEECH } from "@mypersonaltutor/shared";
import { z } from "zod";
import { cleanVocabularyTerm } from "../../database/vocabulary-utils.js";

export const vocabularyPartOfSpeechSchema = z.enum(VOCABULARY_PARTS_OF_SPEECH);

export const vocabularyStatusSchema = z.enum(["active", "archived"]);

export const vocabularyStatusFilterSchema = z.enum([
  "active",
  "archived",
  "all",
]);

export const vocabularyCollectionParamsSchema = z.object({
  learnerId: z.uuid(),
  pathId: z.uuid(),
});

export const vocabularyItemParamsSchema = z.object({
  learnerId: z.uuid(),
  pathId: z.uuid(),
  itemId: z.uuid(),
});

export const listVocabularyQuerySchema = z.object({
  status: vocabularyStatusFilterSchema.default("active"),
  q: z.string().trim().max(200).optional(),
});

const vocabularyTermSchema = z
  .string()
  .transform((value) => cleanVocabularyTerm(value))
  .refine((value) => value.length >= 1, {
    message: "Term is required and cannot be empty",
  })
  .refine((value) => value.length <= 120, {
    message: "Term must be at most 120 characters",
  });

const vocabularyMeaningSchema = z
  .string()
  .transform((value) => value.normalize("NFC").trim())
  .refine((value) => value.length >= 1, {
    message: "Meaning is required and cannot be empty",
  })
  .refine((value) => value.length <= 500, {
    message: "Meaning must be at most 500 characters",
  });

function optionalNullableTextSchema(maxLength: number, fieldLabel: string) {
  return z
    .union([z.string(), z.null()])
    .optional()
    .transform((value) => {
      if (value === undefined || value === null) {
        return value;
      }
      const trimmed = value.normalize("NFC").trim();
      return trimmed.length === 0 ? null : trimmed;
    })
    .refine((value) => value === undefined || value === null || value.length <= maxLength, {
      message: `${fieldLabel} must be at most ${maxLength} characters`,
    });
}

export const createVocabularySchema = z.object({
  term: vocabularyTermSchema,
  meaning: vocabularyMeaningSchema,
  partOfSpeech: vocabularyPartOfSpeechSchema.nullable().optional(),
  exampleSentence: optionalNullableTextSchema(1000, "Example sentence"),
  exampleTranslation: optionalNullableTextSchema(1000, "Example translation"),
  notes: optionalNullableTextSchema(1000, "Notes"),
  sourceSessionId: z.uuid().nullable().optional(),
});

export const updateVocabularySchema = z
  .object({
    term: vocabularyTermSchema.optional(),
    meaning: vocabularyMeaningSchema.optional(),
    partOfSpeech: vocabularyPartOfSpeechSchema.nullable().optional(),
    exampleSentence: optionalNullableTextSchema(1000, "Example sentence"),
    exampleTranslation: optionalNullableTextSchema(1000, "Example translation"),
    notes: optionalNullableTextSchema(1000, "Notes"),
    status: vocabularyStatusSchema.optional(),
  })
  .refine(
    (payload) => Object.values(payload).some((value) => value !== undefined),
    { message: "At least one field must be provided for update" },
  );
