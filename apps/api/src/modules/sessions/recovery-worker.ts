import type { FastifyInstance } from "fastify";
import type { PracticeSessionRepository } from "../../database/repositories/practice-session.repository.js";
import {
  SESSION_RECOVERY_SWEEP_INTERVAL_MS,
  SESSION_STALE_TIMEOUT_MS,
} from "./lifecycle.js";

export interface IntervalTimerHandle {
  unref?: () => void;
}

export interface SessionRecoveryWorkerOptions {
  sessions: Pick<PracticeSessionRepository, "recoverStaleActiveSessions">;
  sweepIntervalMs?: number | undefined;
  staleTimeoutMs?: number | undefined;
  setIntervalFn?: (
    callback: () => void,
    intervalMs: number,
  ) => IntervalTimerHandle;
  clearIntervalFn?: (handle: IntervalTimerHandle) => void;
}

export interface SessionRecoveryWorkerHandle {
  isTimerActive(): boolean;
  runSweep(): number;
}

/**
 * Register the Fastify lifecycle hooks that run stale-session recovery once
 * after the server successfully binds its listening socket (`onListen`) and
 * periodically thereafter until Fastify closes.
 */
export function registerSessionRecoveryWorker(
  app: FastifyInstance,
  options: SessionRecoveryWorkerOptions,
): SessionRecoveryWorkerHandle {
  const sweepIntervalMs =
    options.sweepIntervalMs ?? SESSION_RECOVERY_SWEEP_INTERVAL_MS;
  const staleTimeoutMs = options.staleTimeoutMs ?? SESSION_STALE_TIMEOUT_MS;
  const setIntervalFn =
    options.setIntervalFn ??
    ((callback: () => void, ms: number): IntervalTimerHandle =>
      setInterval(callback, ms));
  const clearIntervalFn =
    options.clearIntervalFn ??
    ((handle: IntervalTimerHandle): void => {
      clearInterval(handle as ReturnType<typeof setInterval>);
    });

  let timer: IntervalTimerHandle | null = null;
  let closed = false;

  const stopTimer = (): void => {
    if (timer !== null) {
      clearIntervalFn(timer);
      timer = null;
    }
  };

  const runSweep = (): number => {
    if (closed) {
      return 0;
    }
    try {
      const result = options.sessions.recoverStaleActiveSessions(staleTimeoutMs);
      if (result.recoveredCount > 0) {
        app.log.info(
          {
            recoveredCount: result.recoveredCount,
            recoveredAt: result.recoveredAt,
          },
          "Recovered stale active practice sessions",
        );
      }
      return result.recoveredCount;
    } catch (err) {
      app.log.error(
        { err },
        "Stale practice session recovery sweep failed",
      );
      return 0;
    }
  };

  app.addHook("onListen", async () => {
    if (closed) {
      return;
    }
    runSweep();
    if (closed || timer !== null) {
      return;
    }
    timer = setIntervalFn(() => {
      runSweep();
    }, sweepIntervalMs);
    timer.unref?.();
  });

  app.addHook("onClose", async () => {
    closed = true;
    stopTimer();
  });

  return {
    isTimerActive: () => timer !== null,
    runSweep,
  };
}
