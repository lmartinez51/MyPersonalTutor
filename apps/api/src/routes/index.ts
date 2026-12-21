import type { FastifyInstance } from "fastify";
import type { DatabaseContext } from "../plugins/database.js";
import { registerLocalDataRoutes } from "../modules/data/routes.js";
import { registerHealthRoutes } from "../modules/health/routes.js";
import { registerLearningIntelligenceRoutes } from "../modules/intelligence/routes.js";
import type { LearningIntelligenceService } from "../modules/intelligence/service.js";
import { registerLearningRoutes } from "../modules/learning/routes.js";
import { registerObservationRoutes } from "../modules/observations/routes.js";
import { ClientSecretService } from "../modules/realtime/client-secret.service.js";
import { registerRealtimeRoutes } from "../modules/realtime/routes.js";
import { registerSessionRoutes } from "../modules/sessions/routes.js";
import { registerReviewRoutes } from "../modules/reviews/routes.js";
import type { SessionLearningAnalysisWorkerHandle } from "../modules/analysis/worker.js";
import { registerVocabularyRoutes } from "../modules/vocabulary/routes.js";

export interface RouteDependencies {
  database: DatabaseContext;
  serviceName: string;
  serviceVersion: string;
  allowedOrigins: readonly string[];
  learningIntelligenceService: LearningIntelligenceService;
  clientSecretService: ClientSecretService;
  analysisWorker: SessionLearningAnalysisWorkerHandle;
}

/** Register all API route modules cleanly under Fastify. */
export function registerRoutes(
  app: FastifyInstance,
  deps: RouteDependencies,
): void {
  registerHealthRoutes(app, {
    db: deps.database.db,
    serviceName: deps.serviceName,
    serviceVersion: deps.serviceVersion,
  });

  registerLearningRoutes(app, {
    learners: deps.database.learners,
    learningPaths: deps.database.learningPaths,
  });

  registerLearningIntelligenceRoutes(app, {
    learningIntelligence: deps.learningIntelligenceService,
  });

  registerSessionRoutes(app, {
    learners: deps.database.learners,
    learningPaths: deps.database.learningPaths,
    sessions: deps.database.sessions,
    sessionSummaries: deps.database.sessionSummaries,
    sessionAnalysisJobs: deps.database.sessionAnalysisJobs,
    analysisWorker: deps.analysisWorker,
  });

  registerObservationRoutes(app, {
    learners: deps.database.learners,
    learningPaths: deps.database.learningPaths,
    observations: deps.database.observations,
  });

  registerVocabularyRoutes(app, {
    learners: deps.database.learners,
    learningPaths: deps.database.learningPaths,
    vocabulary: deps.database.vocabulary,
  });

  registerReviewRoutes(app, {
    learners: deps.database.learners,
    learningPaths: deps.database.learningPaths,
    vocabularyReviews: deps.database.vocabularyReviews,
  });

  registerLocalDataRoutes(app, {
    localData: deps.database.localData,
  });

  registerRealtimeRoutes(app, {
    allowedOrigins: deps.allowedOrigins,
    service: deps.clientSecretService,
  });
}
