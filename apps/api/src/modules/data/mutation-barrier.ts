import type { FastifyInstance, FastifyRequest } from "fastify";
import { ConflictError } from "../../plugins/error-handler.js";

export type DataBarrierRouteKind = "none" | "mutation" | "deletion";

export const LEARNER_MUTATION_ROUTE_KEYS: ReadonlySet<string> = new Set([
  "POST /api/learners",
  "PATCH /api/learners/:id",
  "DELETE /api/learners/:id",
  "PATCH /api/learners/:learnerId/paths/:pathId",
  "POST /api/sessions",
  "PATCH /api/sessions/:id",
  "POST /api/sessions/:id/heartbeat",
  "PUT /api/sessions/:id/summary",
  "POST /api/sessions/:id/finalize",
  "DELETE /api/sessions/:id",
  "POST /api/learners/:learnerId/paths/:pathId/vocabulary",
  "PATCH /api/learners/:learnerId/paths/:pathId/vocabulary/:itemId",
  "DELETE /api/learners/:learnerId/paths/:pathId/vocabulary/:itemId",
  "POST /api/learners/:learnerId/paths/:pathId/vocabulary/:itemId/reviews",
  "PATCH /api/learners/:learnerId/paths/:pathId/observations/:observationId",
  "DELETE /api/learners/:learnerId/paths/:pathId/observations/:observationId",
  "POST /api/realtime/client-secret",
]);

export function classifyDataBarrierRoute(
  method: string,
  routeUrl: string | undefined,
): DataBarrierRouteKind {
  if (!routeUrl) {
    return "none";
  }
  const normalizedMethod = method.toUpperCase();
  if (normalizedMethod === "DELETE" && routeUrl === "/api/data") {
    return "deletion";
  }
  if (LEARNER_MUTATION_ROUTE_KEYS.has(`${normalizedMethod} ${routeUrl}`)) {
    return "mutation";
  }
  return "none";
}

export interface LocalDataBarrierLease {
  readonly id: number;
  readonly kind: "mutation" | "deletion";
  readonly isReleased: boolean;
  release(): void;
}

export type AcquireDeletionLeaseResult =
  | { ok: true; lease: LocalDataBarrierLease }
  | { ok: false; reason: "deletion_in_progress" | "mutations_in_flight" };

/**
 * Process-scoped server-side coordination barrier for local full-data deletion.
 *
 * Ensures that even across multiple browser tabs or independent HTTP clients:
 * - No learner-owned mutation request can enter while `DELETE /api/data` is active.
 * - `DELETE /api/data` is rejected with HTTP 409 while any earlier learner-owned
 *   mutation request is still in flight (including async body streaming/parsing).
 * - Every acquired lease is released idempotently at most once.
 */
export class LocalDataMutationBarrier {
  private activeMutationCount = 0;
  private deletionActive = false;
  private nextLeaseId = 1;

  get activeMutations(): number {
    return this.activeMutationCount;
  }

  get isDeleting(): boolean {
    return this.deletionActive;
  }

  tryAcquireMutationLease(): LocalDataBarrierLease | null {
    if (this.deletionActive) {
      return null;
    }

    const id = this.nextLeaseId;
    this.nextLeaseId += 1;
    this.activeMutationCount += 1;
    let released = false;

    return {
      id,
      kind: "mutation",
      get isReleased(): boolean {
        return released;
      },
      release: (): void => {
        if (released) {
          return;
        }
        released = true;
        this.activeMutationCount = Math.max(0, this.activeMutationCount - 1);
      },
    };
  }

  tryAcquireDeletionLease(): AcquireDeletionLeaseResult {
    if (this.deletionActive) {
      return { ok: false, reason: "deletion_in_progress" };
    }
    if (this.activeMutationCount > 0) {
      return { ok: false, reason: "mutations_in_flight" };
    }

    const id = this.nextLeaseId;
    this.nextLeaseId += 1;
    this.deletionActive = true;
    let released = false;

    return {
      ok: true,
      lease: {
        id,
        kind: "deletion",
        get isReleased(): boolean {
          return released;
        },
        release: (): void => {
          if (released) {
            return;
          }
          released = true;
          this.deletionActive = false;
        },
      },
    };
  }
}

export const EXEMPT_MUTATION_ROUTE_KEYS: ReadonlySet<string> = new Set();

const MUTATING_HTTP_METHODS: ReadonlySet<string> = new Set([
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
]);

export function isMutatingHttpMethod(method: string): boolean {
  return MUTATING_HTTP_METHODS.has(method.toUpperCase());
}

/**
 * Verifies that every mutating HTTP route under `/api/*` is explicitly classified
 * in the local data deletion barrier (or explicitly exempted). Prevents a future
 * mutating endpoint from silently bypassing deletion coordination.
 */
export function assertApiRouteBarrierCoverage(
  method: string,
  routeUrl: string | undefined,
): void {
  if (!routeUrl || !routeUrl.startsWith("/api/")) {
    return;
  }
  const normalizedMethod = method.toUpperCase();
  if (!isMutatingHttpMethod(normalizedMethod)) {
    return;
  }
  const routeKey = `${normalizedMethod} ${routeUrl}`;
  if (
    classifyDataBarrierRoute(normalizedMethod, routeUrl) === "none" &&
    !EXEMPT_MUTATION_ROUTE_KEYS.has(routeKey)
  ) {
    throw new Error(
      `Unclassified mutating API route "${routeKey}" registered without LocalDataMutationBarrier coverage. Add it to LEARNER_MUTATION_ROUTE_KEYS or EXEMPT_MUTATION_ROUTE_KEYS.`,
    );
  }
}

/**
 * Register Fastify lifecycle hooks enforcing the server-side mutation/deletion
 * barrier across the full asynchronous request lifecycle (`onRequest` through
 * `onResponse` / `onError` / `onRequestAbort`) and fail-closed `onRoute` coverage
 * enforcement for every mutating `/api/*` endpoint.
 */
export function registerLocalDataMutationBarrier(
  app: FastifyInstance,
  barrier: LocalDataMutationBarrier = new LocalDataMutationBarrier(),
): LocalDataMutationBarrier {
  const requestLeases = new WeakMap<FastifyRequest, LocalDataBarrierLease>();

  const releaseRequestLease = (request: FastifyRequest): void => {
    const lease = requestLeases.get(request);
    if (!lease) {
      return;
    }
    requestLeases.delete(request);
    lease.release();
  };

  app.addHook("onRoute", (routeOptions) => {
    const methods = Array.isArray(routeOptions.method)
      ? routeOptions.method
      : [routeOptions.method];
    for (const method of methods) {
      assertApiRouteBarrierCoverage(method, routeOptions.url);
    }
  });

  app.addHook("onRequest", async (request) => {
    const kind = classifyDataBarrierRoute(
      request.method,
      request.routeOptions?.url,
    );
    if (kind === "none") {
      return;
    }

    if (kind === "mutation") {
      const lease = barrier.tryAcquireMutationLease();
      if (!lease) {
        throw new ConflictError(
          "Cannot modify local learner data while full data deletion is in progress. Please wait for deletion to finish.",
        );
      }
      requestLeases.set(request, lease);
      return;
    }

    const acquired = barrier.tryAcquireDeletionLease();
    if (!acquired.ok) {
      if (acquired.reason === "deletion_in_progress") {
        throw new ConflictError("Full local data deletion is already in progress.");
      }
      throw new ConflictError(
        "Cannot delete all local data while another save or update is in progress. Please wait a moment and try again.",
      );
    }
    requestLeases.set(request, acquired.lease);
  });

  app.addHook("onError", async (request) => {
    releaseRequestLease(request);
  });

  app.addHook("onResponse", async (request) => {
    releaseRequestLease(request);
  });

  app.addHook("onRequestAbort", async (request) => {
    releaseRequestLease(request);
  });

  return barrier;
}
