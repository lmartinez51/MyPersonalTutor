import type { FastifyInstance } from "fastify";
import type { LearnerProfileRepository } from "../../database/repositories/learner-profile.repository.js";
import type { LearningPathRepository } from "../../database/repositories/learning-path.repository.js";
import { NotFoundError } from "../../plugins/error-handler.js";
import {
  createLearnerSchema,
  learnerIdParamsSchema,
  learnerPathsParamsSchema,
  learningPathParamsSchema,
  updateLearnerSchema,
  updateLearningPathSchema,
} from "./schemas.js";

/** Register CRUD routes for normalized learner profiles and independent learning paths. */
export function registerLearningRoutes(
  app: FastifyInstance,
  deps: {
    learners: LearnerProfileRepository;
    learningPaths: LearningPathRepository;
  },
): void {
  app.post("/api/learners", async (request, reply) => {
    const body = createLearnerSchema.parse(request.body);
    const created = deps.learners.createWithInitialPaths(body);
    return reply.code(201).send({ data: created });
  });

  app.get("/api/learners", async () => {
    return { data: deps.learners.list() };
  });

  app.get("/api/learners/:id", async (request) => {
    const { id } = learnerIdParamsSchema.parse(request.params);
    const learner = deps.learners.findById(id);
    if (!learner) {
      throw new NotFoundError(`Learner profile ${id} was not found`);
    }
    return { data: learner };
  });

  app.patch("/api/learners/:id", async (request) => {
    const { id } = learnerIdParamsSchema.parse(request.params);
    const body = updateLearnerSchema.parse(request.body);
    const updated = deps.learners.update(id, body);
    if (!updated) {
      throw new NotFoundError(`Learner profile ${id} was not found`);
    }
    return { data: updated };
  });

  app.delete("/api/learners/:id", async (request, reply) => {
    const { id } = learnerIdParamsSchema.parse(request.params);
    const deleted = deps.learners.delete(id);
    if (!deleted) {
      throw new NotFoundError(`Learner profile ${id} was not found`);
    }
    return reply.code(204).send();
  });

  app.get("/api/learners/:learnerId/paths", async (request) => {
    const { learnerId } = learnerPathsParamsSchema.parse(request.params);
    const learner = deps.learners.findById(learnerId);
    if (!learner) {
      throw new NotFoundError(`Learner profile ${learnerId} was not found`);
    }
    return { data: deps.learningPaths.listByLearner(learnerId) };
  });

  app.get("/api/learners/:learnerId/paths/:pathId", async (request) => {
    const { learnerId, pathId } = learningPathParamsSchema.parse(
      request.params,
    );
    const learner = deps.learners.findById(learnerId);
    if (!learner) {
      throw new NotFoundError(`Learner profile ${learnerId} was not found`);
    }
    const path = deps.learningPaths.findByIdForLearner(learnerId, pathId);
    if (!path) {
      throw new NotFoundError(
        `Learning path ${pathId} was not found for learner ${learnerId}`,
      );
    }
    return { data: path };
  });

  app.patch("/api/learners/:learnerId/paths/:pathId", async (request) => {
    const { learnerId, pathId } = learningPathParamsSchema.parse(
      request.params,
    );
    const body = updateLearningPathSchema.parse(request.body);
    const learner = deps.learners.findById(learnerId);
    if (!learner) {
      throw new NotFoundError(`Learner profile ${learnerId} was not found`);
    }
    const updated = deps.learningPaths.updateForLearner(
      learnerId,
      pathId,
      body,
    );
    if (!updated) {
      throw new NotFoundError(
        `Learning path ${pathId} was not found for learner ${learnerId}`,
      );
    }
    return { data: updated };
  });
}
