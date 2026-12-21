import type { FastifyInstance } from "fastify";
import { learningIntelligenceParamsSchema } from "./schemas.js";
import type { LearningIntelligenceService } from "./service.js";

export interface LearningIntelligenceRouteDeps {
  learningIntelligence: LearningIntelligenceService;
}

/**
 * Register the strictly read-only, path-scoped learning intelligence route.
 * Does not mutate learner records and does not acquire a deletion-barrier lease.
 */
export function registerLearningIntelligenceRoutes(
  app: FastifyInstance,
  deps: LearningIntelligenceRouteDeps,
): void {
  app.get(
    "/api/learners/:learnerId/paths/:pathId/learning-intelligence",
    async (request, reply) => {
      const { learnerId, pathId } = learningIntelligenceParamsSchema.parse(
        request.params,
      );
      const snapshot = deps.learningIntelligence.getForLearnerPath(
        learnerId,
        pathId,
      );
      reply.header("Cache-Control", "no-store");
      return { data: snapshot };
    },
  );
}
