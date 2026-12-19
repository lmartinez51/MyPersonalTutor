import type { FastifyInstance } from "fastify";
import type { DatabaseContext } from "../plugins/database.js";
import { registerHealthRoutes } from "../modules/health/routes.js";
import { registerLearningRoutes } from "../modules/learning/routes.js";
import { ClientSecretService } from "../modules/realtime/client-secret.service.js";
import { registerRealtimeRoutes } from "../modules/realtime/routes.js";
import { registerSessionRoutes } from "../modules/sessions/routes.js";
import { registerReviewRoutes } from "../modules/reviews/routes.js";
import { registerVocabularyRoutes } from "../modules/vocabulary/routes.js";

export interface RouteDependencies {
  database: DatabaseContext;
  serviceName: string;
  serviceVersion: string;
  allowedOrigins: readonly string[];
  clientSecretService: ClientSecretService;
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

  registerSessionRoutes(app, {
    learners: deps.database.learners,
    learningPaths: deps.database.learningPaths,
    sessions: deps.database.sessions,
    sessionSummaries: deps.database.sessionSummaries,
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

  registerRealtimeRoutes(app, {
    allowedOrigins: deps.allowedOrigins,
    service: deps.clientSecretService,
  });
}
