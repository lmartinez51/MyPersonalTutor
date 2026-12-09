import type { FastifyInstance } from "fastify";
import type { DatabaseContext } from "../plugins/database.js";
import { registerHealthRoutes } from "../modules/health/routes.js";
import { registerLearningRoutes } from "../modules/learning/routes.js";
import { registerSessionRoutes } from "../modules/sessions/routes.js";

export interface RouteDependencies {
  database: DatabaseContext;
  serviceName: string;
  serviceVersion: string;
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

  registerLearningRoutes(app, deps.database.learners);

  registerSessionRoutes(app, {
    learners: deps.database.learners,
    sessions: deps.database.sessions,
  });
}
