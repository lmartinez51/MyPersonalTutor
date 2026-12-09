import type { HealthResponse, ReadinessResponse } from "@mypersonaltutor/shared";
import type { FastifyInstance } from "fastify";
import {
  checkDatabaseHealth,
  type SqliteDatabase,
} from "../../database/connection.js";

export interface HealthRouteDeps {
  db: SqliteDatabase;
  serviceName: string;
  serviceVersion: string;
}

/** Register liveness (`/api/health`) and dependency readiness (`/api/ready`) routes. */
export function registerHealthRoutes(
  app: FastifyInstance,
  deps: HealthRouteDeps,
): void {
  app.get("/api/health", async (): Promise<HealthResponse> => ({
    status: "ok",
    service: deps.serviceName,
    version: deps.serviceVersion,
  }));

  app.get("/api/ready", async (_request, reply): Promise<ReadinessResponse> => {
    const dbHealth = checkDatabaseHealth(deps.db);
    if (!dbHealth.ok) {
      void reply.code(503);
      return {
        status: "not_ready",
        service: deps.serviceName,
        version: deps.serviceVersion,
        checks: {
          database: "unavailable",
        },
      };
    }

    return {
      status: "ready",
      service: deps.serviceName,
      version: deps.serviceVersion,
      checks: {
        database: "ok",
        migrationsApplied: dbHealth.migrationsApplied,
      },
    };
  });
}
