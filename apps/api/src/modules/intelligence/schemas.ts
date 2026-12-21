import { z } from "zod";

export const learningIntelligenceParamsSchema = z.object({
  learnerId: z.string().uuid("learnerId must be a valid UUID"),
  pathId: z.string().uuid("pathId must be a valid UUID"),
});
