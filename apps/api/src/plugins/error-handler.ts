import type { ApiErrorDetail, ApiErrorResponse } from "@mypersonaltutor/shared";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";

/** Base operational HTTP error with deterministic code and status mapping. */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: ApiErrorDetail[];

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: ApiErrorDetail[],
  ) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: ApiErrorDetail[]) {
    super(400, "VALIDATION_ERROR", message, details);
    this.name = "ValidationError";
  }
}

export class NotFoundError extends AppError {
  constructor(message: string) {
    super(404, "NOT_FOUND", message);
    this.name = "NotFoundError";
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super(409, "CONFLICT", message);
    this.name = "ConflictError";
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message: string) {
    super(503, "SERVICE_UNAVAILABLE", message);
    this.name = "ServiceUnavailableError";
  }
}

function buildErrorEnvelope(
  code: string,
  message: string,
  requestId: string,
  details?: ApiErrorDetail[],
): ApiErrorResponse {
  const payload: ApiErrorResponse = {
    error: {
      code,
      message,
      requestId,
    },
  };
  if (details && details.length > 0) {
    payload.error.details = details;
  }
  return payload;
}

function formatZodIssues(error: ZodError): ApiErrorDetail[] {
  return error.issues.map((issue) => ({
    field: issue.path.map(String).join(".") || "body",
    message: issue.message,
  }));
}

function isFastifyError(error: unknown): error is FastifyError {
  return (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    typeof (error as { statusCode?: unknown }).statusCode === "number"
  );
}

/** Register centralized 404 and error handling with consistent JSON envelopes. */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setNotFoundHandler((request: FastifyRequest, reply: FastifyReply) => {
    void reply
      .code(404)
      .send(
        buildErrorEnvelope(
          "ROUTE_NOT_FOUND",
          `Route ${request.method} ${request.url} was not found`,
          request.id,
        ),
      );
  });

  app.setErrorHandler(
    (error: unknown, request: FastifyRequest, reply: FastifyReply) => {
      if (error instanceof AppError) {
        if (error.statusCode >= 500) {
          request.log.error({ err: error, code: error.code }, error.message);
        } else {
          request.log.warn({ code: error.code }, error.message);
        }
        void reply
          .code(error.statusCode)
          .send(
            buildErrorEnvelope(
              error.code,
              error.message,
              request.id,
              error.details,
            ),
          );
        return;
      }

      if (error instanceof ZodError) {
        const details = formatZodIssues(error);
        request.log.warn({ details }, "Request validation failed");
        void reply
          .code(400)
          .send(
            buildErrorEnvelope(
              "VALIDATION_ERROR",
              "Request validation failed",
              request.id,
              details,
            ),
          );
        return;
      }

      if (isFastifyError(error) && error.statusCode && error.statusCode < 500) {
        const code =
          error.code === "FST_ERR_CTP_INVALID_JSON_BODY"
            ? "INVALID_JSON"
            : "BAD_REQUEST";
        request.log.warn({ err: error, code }, error.message);
        void reply
          .code(error.statusCode)
          .send(buildErrorEnvelope(code, error.message, request.id));
        return;
      }

      request.log.error({ err: error }, "Unhandled API error");
      void reply
        .code(500)
        .send(
          buildErrorEnvelope(
            "INTERNAL_ERROR",
            "An unexpected internal error occurred",
            request.id,
          ),
        );
    },
  );
}
