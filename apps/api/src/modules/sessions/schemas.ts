import { z } from "zod";
import { cefrLevelSchema, correctionModeSchema } from "../learning/schemas.js";

export const sessionStatusSchema = z.enum([
  "planned",
  "active",
  "completed",
  "cancelled",
]);

export const sessionIdParamsSchema = z.object({
  id: z.uuid(),
});

export const listSessionsQuerySchema = z.object({
  learnerId: z.uuid().optional(),
});

export const createSessionSchema = z.object({
  learnerId: z.uuid(),
  topic: z.string().trim().min(1).max(160),
  status: sessionStatusSchema.default("planned"),
  targetLanguage: z.string().trim().min(2).max(50).optional(),
  supportLanguage: z.string().trim().min(2).max(50).optional(),
  cefrLevel: cefrLevelSchema.optional(),
  correctionMode: correctionModeSchema.optional(),
  summaryNotes: z.string().trim().max(2000).nullable().optional(),
});

export const updateSessionSchema = z
  .object({
    topic: z.string().trim().min(1).max(160).optional(),
    status: sessionStatusSchema.optional(),
    summaryNotes: z.string().trim().max(2000).nullable().optional(),
    endedAt: z.iso.datetime().nullable().optional(),
  })
  .refine(
    (payload) => Object.values(payload).some((value) => value !== undefined),
    { message: "At least one field must be provided for update" },
  );
