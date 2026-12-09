import type { FastifyInstance } from "fastify";
import type { LearnerProfileRepository } from "../../database/repositories/learner-profile.repository.js";
import type { PracticeSessionRepository } from "../../database/repositories/practice-session.repository.js";
import { NotFoundError } from "../../plugins/error-handler.js";
import {
  createSessionSchema,
  listSessionsQuerySchema,
  sessionIdParamsSchema,
  updateSessionSchema,
} from "./schemas.js";

/** Register CRUD routes for practice session metadata. */
export function registerSessionRoutes(
  app: FastifyInstance,
  deps: {
    learners: LearnerProfileRepository;
    sessions: PracticeSessionRepository;
  },
): void {
  app.post("/api/sessions", async (request, reply) => {
    const body = createSessionSchema.parse(request.body);
    const learner = deps.learners.findById(body.learnerId);
    if (!learner) {
      throw new NotFoundError(
        `Learner profile ${body.learnerId} was not found`,
      );
    }

    const created = deps.sessions.create({
      learnerId: learner.id,
      topic: body.topic,
      status: body.status,
      targetLanguage: body.targetLanguage ?? learner.targetLanguage,
      supportLanguage: body.supportLanguage ?? learner.supportLanguage,
      cefrLevel: body.cefrLevel ?? learner.cefrLevel,
      correctionMode: body.correctionMode ?? learner.correctionMode,
      summaryNotes: body.summaryNotes,
    });

    return reply.code(201).send({ data: created });
  });

  app.get("/api/sessions", async (request) => {
    const query = listSessionsQuerySchema.parse(request.query);
    return {
      data: deps.sessions.list(
        query.learnerId ? { learnerId: query.learnerId } : undefined,
      ),
    };
  });

  app.get("/api/sessions/:id", async (request) => {
    const { id } = sessionIdParamsSchema.parse(request.params);
    const session = deps.sessions.findById(id);
    if (!session) {
      throw new NotFoundError(`Practice session ${id} was not found`);
    }
    return { data: session };
  });

  app.patch("/api/sessions/:id", async (request) => {
    const { id } = sessionIdParamsSchema.parse(request.params);
    const body = updateSessionSchema.parse(request.body);
    const updated = deps.sessions.update(id, body);
    if (!updated) {
      throw new NotFoundError(`Practice session ${id} was not found`);
    }
    return { data: updated };
  });

  app.delete("/api/sessions/:id", async (request, reply) => {
    const { id } = sessionIdParamsSchema.parse(request.params);
    const deleted = deps.sessions.delete(id);
    if (!deleted) {
      throw new NotFoundError(`Practice session ${id} was not found`);
    }
    return reply.code(204).send();
  });
}
