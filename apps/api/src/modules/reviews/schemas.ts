import { VOCABULARY_REVIEW_RATINGS } from "@mypersonaltutor/shared";
import { z } from "zod";

export const reviewPathParamsSchema = z.object({
  learnerId: z.string().uuid(),
  pathId: z.string().uuid(),
});

export const reviewItemParamsSchema = z.object({
  learnerId: z.string().uuid(),
  pathId: z.string().uuid(),
  itemId: z.string().uuid(),
});

export const reviewLimitQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const submitVocabularyReviewSchema = z.object({
  rating: z.enum(VOCABULARY_REVIEW_RATINGS),
});
