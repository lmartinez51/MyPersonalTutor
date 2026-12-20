import type { FastifyInstance } from "fastify";
import type { LocalDataRepository } from "../../database/repositories/local-data.repository.js";
import { deleteAllLocalDataSchema } from "./schemas.js";

function buildExportFilename(exportedAtIso: string): string {
  const datePart = exportedAtIso.slice(0, 10);
  return `mypersonaltutor-export-${datePart}.json`;
}

/**
 * Register Milestone 04B.4 local data controls:
 * - `GET /api/data/export`: downloadable versioned JSON snapshot of persistent learner records.
 * - `DELETE /api/data`: explicitly confirmed, active-session-guarded deletion of all local learner data.
 */
export function registerLocalDataRoutes(
  app: FastifyInstance,
  deps: {
    localData: LocalDataRepository;
  },
): void {
  app.get("/api/data/export", async (_request, reply) => {
    const exported = deps.localData.exportAllLearnerData();
    const filename = buildExportFilename(exported.exportedAt);

    return reply
      .code(200)
      .header("Content-Type", "application/json; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="${filename}"`)
      .header("Cache-Control", "no-store")
      .send(JSON.stringify(exported, null, 2));
  });

  app.delete("/api/data", async (request, reply) => {
    const _body = deleteAllLocalDataSchema.parse(request.body);
    const result = deps.localData.deleteAllLearnerData();
    return reply.code(200).send({ data: result });
  });
}
