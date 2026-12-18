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

export const learnerPathsParamsSchema = z.object({
  learnerId: z.uuid(),
});

export const learningPathParamsSchema = z.object({
  learnerId: z.uuid(),
  pathId: z.uuid(),
});

export const createLearnerSchema = z.object({
  displayName: z.string().trim().min(1).max(80),
  supportLanguage: z.string().trim().min(2).max(50).default("Spanish"),
});

export const updateLearnerSchema = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    supportLanguage: z.string().trim().min(2).max(50).optional(),
  })
  .refine(
    (payload) => Object.values(payload).some((value) => value !== undefined),
    { message: "At least one field must be provided for update" },
  );

export const updateLearningPathSchema = z
  .object({
    cefrLevel: cefrLevelSchema.nullable().optional(),
    correctionMode: correctionModeSchema.optional(),
  })
  .refine(
    (payload) =>
      payload.cefrLevel !== undefined || payload.correctionMode !== undefined,
    { message: "At least one field must be provided for update" },
  );
