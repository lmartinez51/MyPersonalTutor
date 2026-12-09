import type { FastifyInstance } from "fastify";
import type { LearnerProfileRepository } from "../../database/repositories/learner-profile.repository.js";
import { NotFoundError } from "../../plugins/error-handler.js";
import {
  createLearnerSchema,
  learnerIdParamsSchema,
  updateLearnerSchema,
} from "./schemas.js";

/** Register CRUD routes for learner profiles and tutor preferences. */
export function registerLearningRoutes(
  app: FastifyInstance,
  learners: LearnerProfileRepository,
): void {
  app.post("/api/learners", async (request, reply) => {
    const body = createLearnerSchema.parse(request.body);
    const created = learners.create(body);
    return reply.code(201).send({ data: created });
  });

  app.get("/api/learners", async () => {
    return { data: learners.list() };
  });

  app.get("/api/learners/:id", async (request) => {
    const { id } = learnerIdParamsSchema.parse(request.params);
    const learner = learners.findById(id);
    if (!learner) {
      throw new NotFoundError(`Learner profile ${id} was not found`);
    }
    return { data: learner };
  });

  app.patch("/api/learners/:id", async (request) => {
    const { id } = learnerIdParamsSchema.parse(request.params);
    const body = updateLearnerSchema.parse(request.body);
    const updated = learners.update(id, body);
    if (!updated) {
      throw new NotFoundError(`Learner profile ${id} was not found`);
    }
    return { data: updated };
  });

  app.delete("/api/learners/:id", async (request, reply) => {
    const { id } = learnerIdParamsSchema.parse(request.params);
    const deleted = learners.delete(id);
    if (!deleted) {
      throw new NotFoundError(`Learner profile ${id} was not found`);
    }
    return reply.code(204).send();
  });
}
