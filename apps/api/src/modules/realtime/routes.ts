import type { FastifyInstance } from "fastify";
import { AppError } from "../../plugins/error-handler.js";
import type { ClientSecretService } from "./client-secret.service.js";
import { createRealtimeClientSecretSchema } from "./schemas.js";

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 15;

export interface RealtimeRouteOptions {
  allowedOrigin: string;
  service: ClientSecretService;
}

/** Register privileged Realtime client-secret provisioning route with origin and rate checks. */
export function registerRealtimeRoutes(
  app: FastifyInstance,
  options: RealtimeRouteOptions,
): void {
  const requestTimestamps: number[] = [];

  app.post("/api/realtime/client-secret", async (request, reply) => {
    const origin = request.headers.origin;
    const host = request.headers.host;
    const isSameOrigin =
      origin !== undefined &&
      host !== undefined &&
      (origin === `http://${host}` || origin === `https://${host}`);
    if (origin !== undefined && origin !== options.allowedOrigin && !isSameOrigin) {
      throw new AppError(
        403,
        "FORBIDDEN_ORIGIN",
        "Request origin is not allowed for Realtime session provisioning",
      );
    }

    const now = Date.now();
    while (
      requestTimestamps.length > 0 &&
      requestTimestamps[0] !== undefined &&
      now - requestTimestamps[0] >= RATE_LIMIT_WINDOW_MS
    ) {
      requestTimestamps.shift();
    }

    if (requestTimestamps.length >= RATE_LIMIT_MAX_REQUESTS) {
      throw new AppError(
        429,
        "RATE_LIMITED",
        "Too many Realtime session requests; please wait a moment",
      );
    }
    requestTimestamps.push(now);

    const body = createRealtimeClientSecretSchema.parse(request.body);
    const provisioned = await options.service.createForLearner(body);

    return reply.code(201).send({ data: provisioned });
  });
}
