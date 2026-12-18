import type { FastifyInstance } from "fastify";
import type { LearnerProfileRepository } from "../../database/repositories/learner-profile.repository.js";
import type { LearningPathRepository } from "../../database/repositories/learning-path.repository.js";
import type { VocabularyRepository } from "../../database/repositories/vocabulary.repository.js";
import { NotFoundError } from "../../plugins/error-handler.js";
import {
  createVocabularySchema,
  listVocabularyQuerySchema,
  updateVocabularySchema,
  vocabularyCollectionParamsSchema,
  vocabularyItemParamsSchema,
} from "./schemas.js";

interface VocabularyRouteDeps {
  learners: LearnerProfileRepository;
  learningPaths: LearningPathRepository;
  vocabulary: VocabularyRepository;
}

function requireOwnedLearningPath(
  deps: VocabularyRouteDeps,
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

/** Register learner- and path-scoped CRUD routes for vocabulary items. */
export function registerVocabularyRoutes(
  app: FastifyInstance,
  deps: VocabularyRouteDeps,
): void {
  app.get("/api/learners/:learnerId/paths/:pathId/vocabulary", async (request) => {
    const { learnerId, pathId } = vocabularyCollectionParamsSchema.parse(
      request.params,
    );
    const query = listVocabularyQuerySchema.parse(request.query);
    const learningPath = requireOwnedLearningPath(deps, learnerId, pathId);

    return {
      data: deps.vocabulary.listByPath(learningPath.id, {
        status: query.status,
        q: query.q,
      }),
    };
  });

  app.post(
    "/api/learners/:learnerId/paths/:pathId/vocabulary",
    async (request, reply) => {
      const { learnerId, pathId } = vocabularyCollectionParamsSchema.parse(
        request.params,
      );
      const body = createVocabularySchema.parse(request.body);
      const learningPath = requireOwnedLearningPath(deps, learnerId, pathId);

      const created = deps.vocabulary.create({
        learningPathId: learningPath.id,
        term: body.term,
        meaning: body.meaning,
        partOfSpeech: body.partOfSpeech,
        exampleSentence: body.exampleSentence,
        exampleTranslation: body.exampleTranslation,
        notes: body.notes,
        sourceSessionId: body.sourceSessionId,
      });

      return reply.code(201).send({ data: created });
    },
  );

  app.get(
    "/api/learners/:learnerId/paths/:pathId/vocabulary/:itemId",
    async (request) => {
      const { learnerId, pathId, itemId } = vocabularyItemParamsSchema.parse(
        request.params,
      );
      const learningPath = requireOwnedLearningPath(deps, learnerId, pathId);

      const item = deps.vocabulary.findByIdForPath(learningPath.id, itemId);
      if (!item) {
        throw new NotFoundError(
          `Vocabulary item ${itemId} was not found in learning path ${pathId}`,
        );
      }

      return { data: item };
    },
  );

  app.patch(
    "/api/learners/:learnerId/paths/:pathId/vocabulary/:itemId",
    async (request) => {
      const { learnerId, pathId, itemId } = vocabularyItemParamsSchema.parse(
        request.params,
      );
      const body = updateVocabularySchema.parse(request.body);
      const learningPath = requireOwnedLearningPath(deps, learnerId, pathId);

      const updated = deps.vocabulary.updateForPath(
        learningPath.id,
        itemId,
        body,
      );
      if (!updated) {
        throw new NotFoundError(
          `Vocabulary item ${itemId} was not found in learning path ${pathId}`,
        );
      }

      return { data: updated };
    },
  );

  app.delete(
    "/api/learners/:learnerId/paths/:pathId/vocabulary/:itemId",
    async (request, reply) => {
      const { learnerId, pathId, itemId } = vocabularyItemParamsSchema.parse(
        request.params,
      );
      const learningPath = requireOwnedLearningPath(deps, learnerId, pathId);

      const deleted = deps.vocabulary.deleteForPath(learningPath.id, itemId);
      if (!deleted) {
        throw new NotFoundError(
          `Vocabulary item ${itemId} was not found in learning path ${pathId}`,
        );
      }

      return reply.code(204).send();
    },
  );
}
