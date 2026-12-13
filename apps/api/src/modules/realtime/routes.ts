import type { FastifyInstance } from "fastify";
import {
  normalizeOriginUrl,
  parseStrictOriginHeader,
} from "../../config/env.js";
import { AppError } from "../../plugins/error-handler.js";
import type { ClientSecretService } from "./client-secret.service.js";
import { createRealtimeClientSecretSchema } from "./schemas.js";

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 15;

export interface RealtimeRouteOptions {
  allowedOrigins: readonly string[];
  service: ClientSecretService;
}

/** Register privileged Realtime client-secret provisioning route with strict origin and rate checks. */
export function registerRealtimeRoutes(
  app: FastifyInstance,
  options: RealtimeRouteOptions,
): void {
  const requestTimestamps: number[] = [];
  const normalizedAllowedOrigins = new Set<string>();
  for (const candidate of options.allowedOrigins) {
    const normalized = normalizeOriginUrl(candidate);
    if (normalized !== null) {
      normalizedAllowedOrigins.add(normalized);
    }
  }

  app.post("/api/realtime/client-secret", async (request, reply) => {
    const rawOrigin = request.headers.origin;
    if (typeof rawOrigin !== "string") {
      throw new AppError(
        403,
        "FORBIDDEN_ORIGIN",
        "Request origin header is required for Realtime session provisioning",
      );
    }

    const parsedOrigin = parseStrictOriginHeader(rawOrigin);
    if (parsedOrigin === null || !normalizedAllowedOrigins.has(parsedOrigin)) {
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
