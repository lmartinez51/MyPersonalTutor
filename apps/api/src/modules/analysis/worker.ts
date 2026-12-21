import type { FastifyInstance } from "fastify";
import type { LearningObservationRepository } from "../../database/repositories/learning-observation.repository.js";
import {
  ANALYSIS_LEASE_MS,
  ANALYSIS_MAX_ATTEMPTS,
  type SessionAnalysisJobRepository,
} from "../../database/repositories/session-analysis-job.repository.js";
import {
  LearningAnalysisProviderError,
  type LearningAnalysisErrorCode,
  type LearningAnalysisProvider,
} from "./types.js";

export const ANALYSIS_WORKER_POLL_INTERVAL_MS = 10_000;
export const ANALYSIS_RETRY_BASE_DELAY_MS = 5_000;

export interface IntervalTimerHandle {
  unref?: () => void;
}

export interface SessionLearningAnalysisWorkerOptions {
  jobs: SessionAnalysisJobRepository;
  observations: Pick<LearningObservationRepository, "listByPath">;
  provider: LearningAnalysisProvider | null;
  pollIntervalMs?: number | undefined;
  leaseMs?: number | undefined;
  maxAttempts?: number | undefined;
  retryBaseDelayMs?: number | undefined;
  logger?: Pick<FastifyInstance["log"], "info" | "warn" | "error"> | undefined;
  setIntervalFn?: (
    callback: () => void,
    intervalMs: number,
  ) => IntervalTimerHandle;
  clearIntervalFn?: (handle: IntervalTimerHandle) => void;
}

export interface SessionLearningAnalysisWorkerHandle {
  trigger(): void;
  processNext(): Promise<boolean>;
  flushPending(): Promise<number>;
  stop(): Promise<void>;
  isTimerActive(): boolean;
}

function computeRetryDelayMs(attemptCount: number, baseDelayMs: number): number {
  const exponent = Math.max(0, attemptCount - 1);
  return baseDelayMs * 3 ** exponent;
}

function classifyWorkerError(error: unknown): {
  code: LearningAnalysisErrorCode;
  retryable: boolean;
} {
  if (error instanceof LearningAnalysisProviderError) {
    return {
      code: error.code,
      retryable: error.retryable,
    };
  }
  return {
    code: "UPSTREAM_SERVER_ERROR",
    retryable: true,
  };
}

/**
 * Bounded-concurrency (1 job at a time) background worker that processes durable
 * post-session learning analysis jobs without blocking HTTP finalization requests.
 *
 * Never logs transcript payloads, OpenAI request bodies, or raw model responses.
 */
export class SessionLearningAnalysisWorker
  implements SessionLearningAnalysisWorkerHandle
{
  private readonly pollIntervalMs: number;
  private readonly leaseMs: number;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly setIntervalFn: (
    callback: () => void,
    intervalMs: number,
  ) => IntervalTimerHandle;
  private readonly clearIntervalFn: (handle: IntervalTimerHandle) => void;

  private timer: IntervalTimerHandle | null = null;
  private closed = false;
  private drainPromise: Promise<number> | null = null;
  private triggerScheduled = false;

  constructor(private readonly options: SessionLearningAnalysisWorkerOptions) {
    this.pollIntervalMs =
      options.pollIntervalMs ?? ANALYSIS_WORKER_POLL_INTERVAL_MS;
    this.leaseMs = options.leaseMs ?? ANALYSIS_LEASE_MS;
    this.maxAttempts = options.maxAttempts ?? ANALYSIS_MAX_ATTEMPTS;
    this.retryBaseDelayMs =
      options.retryBaseDelayMs ?? ANALYSIS_RETRY_BASE_DELAY_MS;
    this.setIntervalFn =
      options.setIntervalFn ??
      ((callback: () => void, ms: number): IntervalTimerHandle =>
        setInterval(callback, ms));
    this.clearIntervalFn =
      options.clearIntervalFn ??
      ((handle: IntervalTimerHandle): void => {
        clearInterval(handle as ReturnType<typeof setInterval>);
      });
  }

  start(): void {
    if (this.closed || this.timer !== null) {
      return;
    }

    this.runMaintenanceSweep();
    this.trigger();

    this.timer = this.setIntervalFn(() => {
      if (this.closed) {
        return;
      }
      this.runMaintenanceSweep();
      this.trigger();
    }, this.pollIntervalMs);
    this.timer.unref?.();
  }

  isTimerActive(): boolean {
    return this.timer !== null;
  }

  trigger(): void {
    if (this.closed || this.triggerScheduled) {
      return;
    }
    this.triggerScheduled = true;
    queueMicrotask(() => {
      this.triggerScheduled = false;
      if (this.closed) {
        return;
      }
      void this.flushPending();
    });
  }

  runMaintenanceSweep(): void {
    if (this.closed) {
      return;
    }
    try {
      const expiredCount = this.options.jobs.expireOverdueJobs();
      const recovered = this.options.jobs.recoverAbandonedProcessingJobs(
        this.maxAttempts,
      );
      if (
        expiredCount > 0 ||
        recovered.requeuedCount > 0 ||
        recovered.failedCount > 0
      ) {
        this.options.logger?.info(
          {
            expiredCount,
            requeuedCount: recovered.requeuedCount,
            failedCount: recovered.failedCount,
          },
          "Completed learning analysis maintenance sweep",
        );
      }
    } catch (error) {
      this.options.logger?.error(
        {
          errorName: error instanceof Error ? error.name : "UnknownError",
        },
        "Learning analysis maintenance sweep failed",
      );
    }
  }

  async processNext(): Promise<boolean> {
    if (this.closed) {
      return false;
    }

    this.runMaintenanceSweep();
    let claimed;
    try {
      claimed = this.options.jobs.claimNextDueJob(this.leaseMs);
    } catch (error) {
      this.options.logger?.error(
        {
          errorName: error instanceof Error ? error.name : "UnknownError",
        },
        "Failed to claim learning analysis job",
      );
      return false;
    }
    if (!claimed) {
      return false;
    }

    try {
      if (!this.options.provider) {
        throw new LearningAnalysisProviderError(
          "MISSING_API_KEY",
          "OpenAI API key is not configured for learning analysis",
          false,
        );
      }

      const existingObservations = this.options.observations
        .listByPath(claimed.learningPathId, { status: "all", kind: "all" })
        .map((obs) => ({
          id: obs.id,
          kind: obs.kind,
          title: obs.title,
          description: obs.description,
          status: obs.status,
        }));

      const proposal = await this.options.provider.analyzeSession({
        sessionTopic: claimed.sessionTopic,
        targetLanguage: claimed.targetLanguage,
        supportLanguage: claimed.supportLanguage,
        cefrLevel: claimed.cefrLevel,
        correctionMode: claimed.correctionMode,
        transcript: claimed.transcript,
        existingObservations,
      });

      if (this.closed) {
        return false;
      }

      const applied = this.options.jobs.applyProposalAndComplete(
        claimed.sessionId,
        claimed.learningPathId,
        proposal,
      );

      if (applied) {
        this.options.logger?.info(
          {
            sessionId: claimed.sessionId,
            applied: true,
            newObservationCount: proposal.newObservations.length,
            existingEvidenceCount:
              proposal.evidenceForExistingObservations.length,
          },
          "Completed post-session learning analysis job",
        );
      } else {
        this.options.logger?.info(
          {
            sessionId: claimed.sessionId,
            applied: false,
          },
          "Skipped persisting post-session learning analysis result because the job is no longer active",
        );
      }
      return true;
    } catch (error) {
      if (this.closed) {
        return false;
      }
      const classified = classifyWorkerError(error);
      const retryDelayMs = computeRetryDelayMs(
        claimed.attemptCount,
        this.retryBaseDelayMs,
      );
      const updated = this.options.jobs.recordAttemptFailure(
        claimed.sessionId,
        classified.code,
        classified.retryable,
        retryDelayMs,
        this.maxAttempts,
      );
      if (updated) {
        this.options.logger?.warn(
          {
            sessionId: claimed.sessionId,
            attemptCount: claimed.attemptCount,
            errorCode: classified.code,
            retryable: classified.retryable,
            resultingStatus: updated.status,
          },
          "Post-session learning analysis attempt failed",
        );
      } else {
        this.options.logger?.info(
          {
            sessionId: claimed.sessionId,
            attemptCount: claimed.attemptCount,
            errorCode: classified.code,
          },
          "Ignored post-session learning analysis failure because the job is no longer active",
        );
      }
      return true;
    }
  }

  async flushPending(): Promise<number> {
    if (this.closed) {
      return 0;
    }
    if (this.drainPromise) {
      return this.drainPromise;
    }

    this.drainPromise = (async () => {
      let processed = 0;
      while (!this.closed) {
        const didWork = await this.processNext();
        if (!didWork) {
          break;
        }
        processed += 1;
      }
      return processed;
    })();

    try {
      return await this.drainPromise;
    } finally {
      this.drainPromise = null;
    }
  }

  async stop(): Promise<void> {
    this.closed = true;
    if (this.timer !== null) {
      this.clearIntervalFn(this.timer);
      this.timer = null;
    }
    if (this.drainPromise) {
      try {
        await this.drainPromise;
      } catch {
        // Ignore shutdown errors cleanly.
      }
    }
  }
}

/**
 * Register the background learning analysis worker with Fastify lifecycle hooks.
 * Starts only after the server acquires its listening socket (`onListen`) and
 * stops cleanly during `onClose`.
 */
export function registerSessionLearningAnalysisWorker(
  app: FastifyInstance,
  options: Omit<SessionLearningAnalysisWorkerOptions, "logger">,
): SessionLearningAnalysisWorker {
  const worker = new SessionLearningAnalysisWorker({
    ...options,
    logger: app.log,
  });

  app.addHook("onListen", async () => {
    worker.start();
  });

  app.addHook("onClose", async () => {
    await worker.stop();
  });

  return worker;
}
