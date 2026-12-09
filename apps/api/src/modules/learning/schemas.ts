import { z } from "zod";

export const cefrLevelSchema = z.enum(["A1", "A2", "B1", "B2", "C1"]);

export const correctionModeSchema = z.enum([
  "after-every-reply",
  "important-mistakes-only",
  "end-of-session",
]);

export const learnerIdParamsSchema = z.object({
  id: z.uuid(),
});

export const createLearnerSchema = z.object({
  displayName: z.string().trim().min(1).max(80),
  targetLanguage: z.string().trim().min(2).max(50),
  supportLanguage: z.string().trim().min(2).max(50),
  cefrLevel: cefrLevelSchema,
  correctionMode: correctionModeSchema.default("important-mistakes-only"),
});

export const updateLearnerSchema = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    targetLanguage: z.string().trim().min(2).max(50).optional(),
    supportLanguage: z.string().trim().min(2).max(50).optional(),
    cefrLevel: cefrLevelSchema.optional(),
    correctionMode: correctionModeSchema.optional(),
  })
  .refine(
    (payload) => Object.values(payload).some((value) => value !== undefined),
    { message: "At least one field must be provided for update" },
  );
