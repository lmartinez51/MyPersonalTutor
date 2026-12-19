import type { FastifyInstance } from "fastify";
import type { LearnerProfileRepository } from "../../database/repositories/learner-profile.repository.js";
import type { LearningObservationRepository } from "../../database/repositories/learning-observation.repository.js";
import type { LearningPathRepository } from "../../database/repositories/learning-path.repository.js";
import { NotFoundError } from "../../plugins/error-handler.js";
import {
  listObservationsQuerySchema,
  observationCollectionParamsSchema,
  observationItemParamsSchema,
  updateObservationSchema,
} from "./schemas.js";

interface ObservationRouteDeps {
  learners: LearnerProfileRepository;
  learningPaths: LearningPathRepository;
  observations: LearningObservationRepository;
}

function requireOwnedLearningPath(
  deps: ObservationRouteDeps,
  learnerId: string,
  pathId: string,
) {
  const learner = deps.learners.findById(learnerId);
  if (!learner) {
    throw new NotFoundError(`Learner profile ${learnerId} was not found`);
  }

  const learningPath = deps.learningPaths.findByIdForLearner(learnerId, pathId);
  if (!learningPath) {
    throw new NotFoundError(
      `Learning path ${pathId} was not found for learner ${learnerId}`,
    );
  }

  return learningPath;
}

/**
 * Register learner- and path-scoped routes for inspecting and managing
 * AI-generated learning observations and read-only session evidence history.
 */
export function registerObservationRoutes(
  app: FastifyInstance,
  deps: ObservationRouteDeps,
): void {
  app.get(
    "/api/learners/:learnerId/paths/:pathId/observations",
    async (request) => {
      const { learnerId, pathId } = observationCollectionParamsSchema.parse(
        request.params,
      );
      const query = listObservationsQuerySchema.parse(request.query);
      const learningPath = requireOwnedLearningPath(deps, learnerId, pathId);

      return {
        data: deps.observations.listByPath(learningPath.id, {
          status: query.status,
          kind: query.kind,
          q: query.q,
        }),
      };
    },
  );

  app.get(
    "/api/learners/:learnerId/paths/:pathId/observations/:observationId",
    async (request) => {
      const { learnerId, pathId, observationId } =
        observationItemParamsSchema.parse(request.params);
      const learningPath = requireOwnedLearningPath(deps, learnerId, pathId);

      const item = deps.observations.findByIdForPath(
        learningPath.id,
        observationId,
      );
      if (!item) {
        throw new NotFoundError(
          `Learning observation ${observationId} was not found in learning path ${pathId}`,
        );
      }

      return { data: item };
    },
  );

  app.patch(
    "/api/learners/:learnerId/paths/:pathId/observations/:observationId",
    async (request) => {
      const { learnerId, pathId, observationId } =
        observationItemParamsSchema.parse(request.params);
      const body = updateObservationSchema.parse(request.body);
      const learningPath = requireOwnedLearningPath(deps, learnerId, pathId);

      const updated = deps.observations.updateForPath(
        learningPath.id,
        observationId,
        body,
      );
      if (!updated) {
        throw new NotFoundError(
          `Learning observation ${observationId} was not found in learning path ${pathId}`,
        );
      }

      return { data: updated };
    },
  );

  app.delete(
    "/api/learners/:learnerId/paths/:pathId/observations/:observationId",
    async (request, reply) => {
      const { learnerId, pathId, observationId } =
        observationItemParamsSchema.parse(request.params);
      const learningPath = requireOwnedLearningPath(deps, learnerId, pathId);

      const deleted = deps.observations.deleteForPath(
        learningPath.id,
        observationId,
      );
      if (!deleted) {
        throw new NotFoundError(
          `Learning observation ${observationId} was not found in learning path ${pathId}`,
        );
      }

      return reply.code(204).send();
    },
  );

  app.get(
    "/api/learners/:learnerId/paths/:pathId/observations/:observationId/evidence",
    async (request) => {
      const { learnerId, pathId, observationId } =
        observationItemParamsSchema.parse(request.params);
      const learningPath = requireOwnedLearningPath(deps, learnerId, pathId);

      const evidence = deps.observations.listEvidenceForObservation(
        learningPath.id,
        observationId,
      );
      if (evidence === null) {
        throw new NotFoundError(
          `Learning observation ${observationId} was not found in learning path ${pathId}`,
        );
      }

      return { data: evidence };
    },
  );
}
