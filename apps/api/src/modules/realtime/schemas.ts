import { z } from "zod";

export const realtimeModelSchema = z.enum([
  "gpt-realtime-2.1",
  "gpt-realtime-2.1-mini",
]);

export const createRealtimeClientSecretSchema = z.object({
  learnerId: z.uuid(),
  learningPathId: z.uuid(),
  scenario: z.string().trim().min(1).max(200).optional(),
  model: realtimeModelSchema.optional(),
});

export type CreateRealtimeClientSecretInput = z.infer<
  typeof createRealtimeClientSecretSchema
>;
