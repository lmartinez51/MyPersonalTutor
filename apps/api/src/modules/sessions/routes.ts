import type { FastifyInstance } from "fastify";
import type { LearnerProfileRepository } from "../../database/repositories/learner-profile.repository.js";
import type { LearningPathRepository } from "../../database/repositories/learning-path.repository.js";
import type { PracticeSessionSummaryRepository } from "../../database/repositories/practice-session-summary.repository.js";
import type { PracticeSessionRepository } from "../../database/repositories/practice-session.repository.js";
import type { SessionAnalysisJobRepository } from "../../database/repositories/session-analysis-job.repository.js";
import {
  NotFoundError,
  ValidationError,
} from "../../plugins/error-handler.js";
import type { SessionLearningAnalysisWorkerHandle } from "../analysis/worker.js";
import {
  createSessionSchema,
  finalizeSessionSchema,
  listSessionsQuerySchema,
  sessionIdParamsSchema,
  updateSessionSchema,
  upsertSessionSummarySchema,
} from "./schemas.js";

/** Register CRUD routes for practice session metadata bound to learning paths. */
export function registerSessionRoutes(
  app: FastifyInstance,
  deps: {
    learners: LearnerProfileRepository;
    learningPaths: LearningPathRepository;
    sessions: PracticeSessionRepository;
    sessionSummaries: PracticeSessionSummaryRepository;
    sessionAnalysisJobs: SessionAnalysisJobRepository;
    analysisWorker: SessionLearningAnalysisWorkerHandle;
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

    const learningPath = deps.learningPaths.findByIdForLearner(
      learner.id,
      body.learningPathId,
    );
    if (!learningPath) {
      throw new NotFoundError(
        `Learning path ${body.learningPathId} was not found for learner ${learner.id}`,
      );
    }

    if (learningPath.cefrLevel === null) {
      throw new ValidationError(
        `Select and save a CEFR level for ${learningPath.targetLanguage} before starting a practice session`,
        [
          {
            field: "learningPathId",
            message: "Selected learning path does not have a CEFR level configured",
          },
        ],
      );
    }

    const created = deps.sessions.create({
      learnerId: learner.id,
      learningPathId: learningPath.id,
      topic: body.topic,
      status: body.status,
      targetLanguage: learningPath.targetLanguage,
      supportLanguage: learner.supportLanguage,
      cefrLevel: learningPath.cefrLevel,
      correctionMode: learningPath.correctionMode,
      summaryNotes: body.summaryNotes,
    });

    return reply.code(201).send({ data: created });
  });

  app.get("/api/sessions", async (request) => {
    const query = listSessionsQuerySchema.parse(request.query);
    return {
      data: deps.sessions.list(
        query.learnerId || query.learningPathId
          ? {
              learnerId: query.learnerId,
              learningPathId: query.learningPathId,
            }
          : undefined,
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

  app.post("/api/sessions/:id/heartbeat", async (request) => {
    const { id } = sessionIdParamsSchema.parse(request.params);
    const heartbeat = deps.sessions.recordHeartbeat(id);
    return { data: heartbeat };
  });

  app.get("/api/sessions/:id/summary", async (request) => {
    const { id } = sessionIdParamsSchema.parse(request.params);
    const summary = deps.sessionSummaries.findForSession(id);
    return { data: summary };
  });

  app.put("/api/sessions/:id/summary", async (request) => {
    const { id } = sessionIdParamsSchema.parse(request.params);
    const body = upsertSessionSummarySchema.parse(request.body);
    const saved = deps.sessionSummaries.upsertForSession(id, body);
    return { data: saved };
  });

  app.post("/api/sessions/:id/finalize", async (request) => {
    const { id } = sessionIdParamsSchema.parse(request.params);
    const body = finalizeSessionSchema.parse(request.body);
    const result = deps.sessionAnalysisJobs.finalizeSessionAndEnqueue(id, body);
    if (result.analysis.status === "queued") {
      deps.analysisWorker.trigger();
    }
    return { data: result };
  });

  app.get("/api/sessions/:id/analysis", async (request) => {
    const { id } = sessionIdParamsSchema.parse(request.params);
    const session = deps.sessions.findById(id);
    if (!session) {
      throw new NotFoundError(`Practice session ${id} was not found`);
    }
    const job = deps.sessionAnalysisJobs.findBySessionId(id);
    return { data: job };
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
