import { z } from "zod";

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
  learningPathId: z.uuid().optional(),
});

export const createSessionSchema = z.object({
  learnerId: z.uuid(),
  learningPathId: z.uuid(),
  topic: z.string().trim().min(1).max(160),
  status: sessionStatusSchema.default("planned"),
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

export const upsertSessionSummarySchema = z.object({
  summary: z.string().max(2000).trim().min(1),
  strengths: z.string().max(1500).trim().default(""),
  corrections: z.string().max(1500).trim().default(""),
  nextSessionFocus: z.string().max(1500).trim().default(""),
});

export const sessionTranscriptMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string(),
});

export const finalizeSessionSchema = z.object({
  status: z.enum(["completed", "cancelled"]),
  transcript: z.array(sessionTranscriptMessageSchema).optional(),
});
