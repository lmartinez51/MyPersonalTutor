import type { FastifyInstance } from "fastify";
import type { LearnerProfileRepository } from "../../database/repositories/learner-profile.repository.js";
import type { LearningPathRepository } from "../../database/repositories/learning-path.repository.js";
import type { VocabularyReviewRepository } from "../../database/repositories/vocabulary-review.repository.js";
import { NotFoundError } from "../../plugins/error-handler.js";
import {
  reviewItemParamsSchema,
  reviewLimitQuerySchema,
  reviewPathParamsSchema,
  submitVocabularyReviewSchema,
} from "./schemas.js";

interface ReviewRouteDeps {
  learners: LearnerProfileRepository;
  learningPaths: LearningPathRepository;
  vocabularyReviews: VocabularyReviewRepository;
}

function requireOwnedLearningPath(
  deps: ReviewRouteDeps,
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

/** Register learner- and path-scoped spaced-repetition review queue, submission, and history routes. */
export function registerReviewRoutes(
  app: FastifyInstance,
  deps: ReviewRouteDeps,
): void {
  app.get(
    "/api/learners/:learnerId/paths/:pathId/review-queue",
    async (request) => {
      const { learnerId, pathId } = reviewPathParamsSchema.parse(
        request.params,
      );
      const { limit } = reviewLimitQuerySchema.parse(request.query);
      const learningPath = requireOwnedLearningPath(deps, learnerId, pathId);

      return {
        data: deps.vocabularyReviews.getDueQueueByPath(learningPath.id, {
          limit,
        }),
      };
    },
  );

  app.post(
    "/api/learners/:learnerId/paths/:pathId/vocabulary/:itemId/reviews",
    async (request, reply) => {
      const { learnerId, pathId, itemId } = reviewItemParamsSchema.parse(
        request.params,
      );
      const { rating } = submitVocabularyReviewSchema.parse(request.body);
      const learningPath = requireOwnedLearningPath(deps, learnerId, pathId);

      const result = deps.vocabularyReviews.submitReviewForPath(
        learningPath.id,
        itemId,
        rating,
      );

      return reply.code(201).send({ data: result });
    },
  );

  app.get(
    "/api/learners/:learnerId/paths/:pathId/vocabulary/:itemId/reviews",
    async (request) => {
      const { learnerId, pathId, itemId } = reviewItemParamsSchema.parse(
        request.params,
      );
      const { limit } = reviewLimitQuerySchema.parse(request.query);
      const learningPath = requireOwnedLearningPath(deps, learnerId, pathId);

      const history = deps.vocabularyReviews.listHistoryForPath(
        learningPath.id,
        itemId,
        limit,
      );
      if (history === null) {
        throw new NotFoundError(
          `Vocabulary item ${itemId} was not found in learning path ${pathId}`,
        );
      }

      return { data: history };
    },
  );
}
