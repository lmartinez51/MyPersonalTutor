import type {
  FinalizePracticeSessionRequest,
  FinalizePracticeSessionResponse,
  SessionLearningAnalysisJob,
  SessionLearningAnalysisStatus,
  SessionTranscriptMessage,
} from "@mypersonaltutor/shared";
import type { TranscriptMessage } from "./transcript";

export const ANALYSIS_POLL_INTERVAL_MS = 2_500;
/**
 * 120 polls * 2.5s = 300s (5 minutes), comfortably covering the backend
 * worker's worst-case ~185s bounded retry window.
 */
export const ANALYSIS_MAX_POLL_ATTEMPTS = 120;

export const FINALIZE_MAX_AUTO_ATTEMPTS = 3;
export const FINALIZE_RETRY_BASE_DELAY_MS = 500;

export const FINALIZE_FAILED_MESSAGE =
  "Could not finish saving this practice session. You can retry submitting it.";

export const PENDING_FINALIZATION_DISCARD_MESSAGE =
  "Your previous practice session has not been saved yet. Starting a new conversation will discard it.";

export const ANALYSIS_POLL_TIMEOUT_MESSAGE =
  "Learning observations are still being prepared in the background. You can check back shortly.";

export type SessionAnalysisDisplayStatus =
  | SessionLearningAnalysisStatus
  | "timed_out"
  | "finalization_failed";

export function buildSessionFinalizeUrl(sessionId: string): string {
  return `/api/sessions/${sessionId}/finalize`;
}

export function buildSessionAnalysisStatusUrl(sessionId: string): string {
  return `/api/sessions/${sessionId}/analysis`;
}

export function isRetryableFinalizationHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export function isRetryableAnalysisPollHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export interface AnalysisPollHttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

/**
 * Fetch and interpret `GET /api/sessions/:id/analysis` for `SessionAnalysisPoller`.
 *
 * - Transient HTTP errors (408, 429, 5xx) throw so the poller retries within
 *   its bounded polling window and displays the background-processing notice
 *   if polling is exhausted.
 * - Definitive non-retryable HTTP errors (e.g. 404) return `null` so polling
 *   stops cleanly instead of polling indefinitely for a missing job.
 */
export async function fetchSessionAnalysisJobStatus(
  sessionId: string,
  fetchFn: (
    input: string,
    init?: RequestInit,
  ) => Promise<AnalysisPollHttpResponse> = (input, init) => fetch(input, init),
): Promise<SessionLearningAnalysisJob | null> {
  const response = await fetchFn(buildSessionAnalysisStatusUrl(sessionId), {
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    if (isRetryableAnalysisPollHttpStatus(response.status)) {
      throw new Error("Transient analysis polling failure");
    }
    return null;
  }

  const body = (await response.json()) as {
    data?: SessionLearningAnalysisJob | null;
  };
  return body?.data ?? null;
}

/**
 * Map a backend learning-analysis job status to a concise, learner-safe status
 * message. Never displays raw provider error messages or internal error codes.
 */
export function formatSessionAnalysisStatusMessage(
  status: SessionLearningAnalysisStatus | null,
): string | null {
  switch (status) {
    case "queued":
    case "processing":
      return "Preparing learning observations…";
    case "completed":
      return "Learning observations updated.";
    case "failed":
      return "Learning analysis could not be completed.";
    case "skipped":
    case null:
      return null;
  }
}

export function isTerminalAnalysisStatus(
  status: SessionLearningAnalysisStatus,
): boolean {
  return status === "completed" || status === "failed" || status === "skipped";
}

function freezeTranscriptSnapshot(
  transcript: readonly SessionTranscriptMessage[],
): readonly SessionTranscriptMessage[] {
  return Object.freeze(
    transcript.map((item) =>
      Object.freeze({
        role: item.role,
        text: item.text,
      }),
    ),
  );
}

/**
 * Maintains the active voice session's in-memory transcript messages,
 * preserving chronological turn order and explicit speaker roles (`user` and
 * `assistant`), with clean reset on new sessions and immutable snapshotting
 * before disconnection.
 */
export class SessionTranscriptCapture {
  private userMessages: TranscriptMessage[] = [];
  private tutorMessages: TranscriptMessage[] = [];
  private orderedMessages: TranscriptMessage[] = [];

  reset(): void {
    this.userMessages = [];
    this.tutorMessages = [];
    this.orderedMessages = [];
  }

  update(
    userMessages: readonly TranscriptMessage[],
    tutorMessages: readonly TranscriptMessage[],
    orderedMessages?: readonly TranscriptMessage[],
  ): void {
    this.userMessages = userMessages.map((msg) => ({ ...msg }));
    this.tutorMessages = tutorMessages.map((msg) => ({ ...msg }));

    if (orderedMessages) {
      this.orderedMessages = orderedMessages.map((msg) => ({ ...msg }));
      return;
    }

    // Fallback interleaving if a caller only supplies split arrays.
    const merged: TranscriptMessage[] = [];
    const maxLen = Math.max(userMessages.length, tutorMessages.length);
    for (let i = 0; i < maxLen; i += 1) {
      if (userMessages[i]) {
        merged.push({ ...userMessages[i]! });
      }
      if (tutorMessages[i]) {
        merged.push({ ...tutorMessages[i]! });
      }
    }
    this.orderedMessages = merged;
  }

  get latestUserMessages(): readonly TranscriptMessage[] {
    return this.userMessages;
  }

  get latestTutorMessages(): readonly TranscriptMessage[] {
    return this.tutorMessages;
  }

  /**
   * Return an immutable chronological snapshot containing only `{ role, text }`
   * for session finalization.
   */
  snapshot(): readonly SessionTranscriptMessage[] {
    const result: SessionTranscriptMessage[] = [];
    for (const msg of this.orderedMessages) {
      const trimmed = msg.text.trim();
      if (trimmed.length === 0) {
        continue;
      }
      result.push(
        Object.freeze({
          role: msg.role,
          text: trimmed,
        }),
      );
    }
    return Object.freeze(result);
  }
}

export interface PendingLateFinalization {
  readonly status: "completed" | "cancelled";
  readonly transcript: readonly SessionTranscriptMessage[];
}

/**
 * In-memory holder for a session that ended (via Stop or unexpected Realtime
 * disconnect) before `POST /api/sessions` returned its persisted session ID.
 * Preserves both the exact terminal status and immutable transcript snapshot.
 */
export class LateSessionFinalizationBuffer {
  private pending: PendingLateFinalization | null = null;

  reset(): void {
    this.pending = null;
  }

  record(
    status: "completed" | "cancelled",
    transcript: readonly SessionTranscriptMessage[],
  ): PendingLateFinalization {
    if (this.pending !== null) {
      return this.pending;
    }
    this.pending = Object.freeze({
      status,
      transcript: freezeTranscriptSnapshot(transcript),
    });
    return this.pending;
  }

  peek(): PendingLateFinalization | null {
    return this.pending;
  }

  consume(): PendingLateFinalization | null {
    const current = this.pending;
    this.pending = null;
    return current;
  }
}

export type SessionFinalizationRequestOutcome =
  | { ok: true; data: FinalizePracticeSessionResponse }
  | { ok: false; retryable: boolean };

export interface PendingRetryFinalization {
  readonly sessionId: string;
  readonly status: "completed" | "cancelled";
  readonly transcript: readonly SessionTranscriptMessage[];
  readonly contextKey: string | null;
}

export type SessionFinalizationResult =
  | {
      outcome: "succeeded";
      data: FinalizePracticeSessionResponse;
      attempts: number;
    }
  | {
      outcome: "failed";
      attempts: number;
      retryable: boolean;
      pending: PendingRetryFinalization;
      message: string;
    }
  | {
      outcome: "ignored";
    };

export interface SessionFinalizationCoordinatorOptions {
  finalizeRequest: (
    sessionId: string,
    payload: FinalizePracticeSessionRequest,
  ) => Promise<SessionFinalizationRequestOutcome>;
  maxAutoAttempts?: number | undefined;
  retryBaseDelayMs?: number | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}

/**
 * Coordinates recoverable, idempotent session finalization from the browser.
 *
 * - Distinguishes in-flight submissions from confirmed finalized sessions.
 * - Blocks duplicate concurrent submissions while a request is in flight.
 * - Marks a session finalized only after backend acceptance.
 * - Retries transient failures with short exponential delays up to 3 automatic
 *   attempts, preserving the exact original status and immutable transcript in
 *   memory for an explicit learner-triggered Retry if all automatic attempts fail.
 */
export class SessionFinalizationCoordinator {
  private readonly maxAutoAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;

  private readonly inFlightSessionIds = new Set<string>();
  private readonly finalizedSessionIds = new Set<string>();
  private pendingRetry: PendingRetryFinalization | null = null;
  private generation = 0;

  constructor(private readonly options: SessionFinalizationCoordinatorOptions) {
    this.maxAutoAttempts = Math.max(
      1,
      options.maxAutoAttempts ?? FINALIZE_MAX_AUTO_ATTEMPTS,
    );
    this.retryBaseDelayMs = Math.max(
      0,
      options.retryBaseDelayMs ?? FINALIZE_RETRY_BASE_DELAY_MS,
    );
    this.sleepFn =
      options.sleepFn ??
      ((ms) => new Promise((resolve) => window.setTimeout(resolve, ms)));
  }

  hasFinalized(sessionId: string): boolean {
    return this.finalizedSessionIds.has(sessionId);
  }

  isInFlight(sessionId: string): boolean {
    return this.inFlightSessionIds.has(sessionId);
  }

  getPendingRetry(): PendingRetryFinalization | null {
    return this.pendingRetry;
  }

  clearPendingRetry(): void {
    this.pendingRetry = null;
  }

  /**
   * Invalidate all in-flight finalization attempts and clear every piece of
   * coordinator bookkeeping (pending retry, in-flight session set, and
   * finalized-session set). Any operation started before `reset()` must return
   * `{ outcome: "ignored" }` without retrying or mutating coordinator state.
   */
  reset(): void {
    this.generation += 1;
    this.pendingRetry = null;
    this.inFlightSessionIds.clear();
    this.finalizedSessionIds.clear();
  }

  async finalize(
    sessionId: string,
    status: "completed" | "cancelled",
    transcript: readonly SessionTranscriptMessage[],
    contextKey: string | null = null,
  ): Promise<SessionFinalizationResult> {
    if (
      this.finalizedSessionIds.has(sessionId) ||
      this.inFlightSessionIds.has(sessionId)
    ) {
      return { outcome: "ignored" };
    }

    const capturedGeneration = this.generation;
    const immutableTranscript = freezeTranscriptSnapshot(transcript);
    this.inFlightSessionIds.add(sessionId);

    const payload: FinalizePracticeSessionRequest = {
      status,
      transcript: immutableTranscript.map((item) => ({
        role: item.role,
        text: item.text,
      })),
    };

    let attempts = 0;
    let lastRetryable = true;

    try {
      for (let attempt = 1; attempt <= this.maxAutoAttempts; attempt += 1) {
        if (this.generation !== capturedGeneration) {
          return { outcome: "ignored" };
        }

        attempts = attempt;
        let outcome: SessionFinalizationRequestOutcome;

        try {
          outcome = await this.options.finalizeRequest(sessionId, payload);
        } catch {
          outcome = { ok: false, retryable: true };
        }

        if (this.generation !== capturedGeneration) {
          return { outcome: "ignored" };
        }

        if (outcome.ok) {
          this.finalizedSessionIds.add(sessionId);
          if (this.pendingRetry?.sessionId === sessionId) {
            this.pendingRetry = null;
          }
          return {
            outcome: "succeeded",
            data: outcome.data,
            attempts,
          };
        }

        lastRetryable = outcome.retryable;
        if (!outcome.retryable) {
          break;
        }

        if (attempt < this.maxAutoAttempts) {
          const delayMs = this.retryBaseDelayMs * 2 ** (attempt - 1);
          await this.sleepFn(delayMs);
          if (this.generation !== capturedGeneration) {
            return { outcome: "ignored" };
          }
        }
      }
    } finally {
      if (this.generation === capturedGeneration) {
        this.inFlightSessionIds.delete(sessionId);
      }
    }

    if (this.generation !== capturedGeneration) {
      return { outcome: "ignored" };
    }

    const existingPending = this.pendingRetry;
    const pending: PendingRetryFinalization =
      existingPending &&
      existingPending.sessionId === sessionId &&
      existingPending.status === status &&
      existingPending.contextKey === contextKey
        ? existingPending
        : Object.freeze({
            sessionId,
            status,
            transcript: immutableTranscript,
            contextKey,
          });
    this.pendingRetry = pending;

    return {
      outcome: "failed",
      attempts,
      retryable: lastRetryable,
      pending,
      message: FINALIZE_FAILED_MESSAGE,
    };
  }

  async retryPending(): Promise<SessionFinalizationResult> {
    const pending = this.pendingRetry;
    if (!pending) {
      return { outcome: "ignored" };
    }
    return this.finalize(
      pending.sessionId,
      pending.status,
      pending.transcript,
      pending.contextKey,
    );
  }
}

export type StartSessionGateResult =
  | { action: "proceed" }
  | {
      action: "confirm_discard";
      pending: PendingRetryFinalization;
      message: string;
    };

/**
 * Prevents silently clearing an unsaved pending finalization when starting a
 * new voice session. Requires an explicit learner decision to discard before
 * clearing the in-memory pending retry state.
 */
export class PendingFinalizationStartGuard {
  private awaitingConfirmation = false;

  constructor(private readonly coordinator: SessionFinalizationCoordinator) {}

  get isAwaitingConfirmation(): boolean {
    if (this.awaitingConfirmation && !this.coordinator.getPendingRetry()) {
      this.awaitingConfirmation = false;
    }
    return this.awaitingConfirmation;
  }

  requestStart(): StartSessionGateResult {
    const pending = this.coordinator.getPendingRetry();
    if (!pending) {
      this.awaitingConfirmation = false;
      return { action: "proceed" };
    }
    this.awaitingConfirmation = true;
    return {
      action: "confirm_discard",
      pending,
      message: PENDING_FINALIZATION_DISCARD_MESSAGE,
    };
  }

  declineDiscard(): PendingRetryFinalization | null {
    this.awaitingConfirmation = false;
    return this.coordinator.getPendingRetry();
  }

  confirmDiscard(): boolean {
    this.awaitingConfirmation = false;
    const hadPending = this.coordinator.getPendingRetry() !== null;
    if (hadPending) {
      this.coordinator.clearPendingRetry();
    }
    return hadPending;
  }

  dismiss(): void {
    this.awaitingConfirmation = false;
  }
}

export interface SessionAnalysisPollerOptions<TTimer = number> {
  fetchJobStatus: (
    sessionId: string,
  ) => Promise<SessionLearningAnalysisJob | null>;
  onStatusChange: (
    message: string | null,
    status: SessionAnalysisDisplayStatus | null,
  ) => void;
  onCompleted: (contextKey: string) => Promise<void> | void;
  intervalMs?: number | undefined;
  maxPolls?: number | undefined;
  setIntervalFn?: (callback: () => void, intervalMs: number) => TTimer;
  clearIntervalFn?: (timerId: TTimer) => void;
}

/**
 * Bounded, context-guarded job status poller for post-session AI learning
 * analysis. Stops automatically at terminal status, on context switches, on
 * polling-limit exhaustion (replacing "Preparing…" with a truthful learner-safe
 * notice), or on page unload, and ignores stale responses from prior sessions
 * or paths.
 */
export class SessionAnalysisPoller<TTimer = number> {
  private readonly intervalMs: number;
  private readonly maxPolls: number;
  private readonly setIntervalFn: (
    callback: () => void,
    intervalMs: number,
  ) => TTimer;
  private readonly clearIntervalFn: (timerId: TTimer) => void;

  private activeContextKey: string | null = null;
  private trackedSessionId: string | null = null;
  private timerId: TTimer | null = null;
  private pollSeq = 0;
  private pollsCompleted = 0;
  private isPollInFlight = false;

  constructor(private readonly options: SessionAnalysisPollerOptions<TTimer>) {
    this.intervalMs = options.intervalMs ?? ANALYSIS_POLL_INTERVAL_MS;
    this.maxPolls = options.maxPolls ?? ANALYSIS_MAX_POLL_ATTEMPTS;
    this.setIntervalFn =
      options.setIntervalFn ??
      ((callback, ms) => window.setInterval(callback, ms) as unknown as TTimer);
    this.clearIntervalFn =
      options.clearIntervalFn ??
      ((id) => window.clearInterval(id as unknown as number));
  }

  get isPolling(): boolean {
    return this.timerId !== null;
  }

  get currentContextKey(): string | null {
    return this.activeContextKey;
  }

  resetForContext(contextKey: string | null): void {
    this.stop();
    this.activeContextKey = contextKey;
    this.options.onStatusChange(null, null);
  }

  stop(): void {
    this.pollSeq += 1;
    this.trackedSessionId = null;
    this.pollsCompleted = 0;
    this.isPollInFlight = false;
    if (this.timerId !== null) {
      const toClear = this.timerId;
      this.timerId = null;
      this.clearIntervalFn(toClear);
    }
  }

  track(job: SessionLearningAnalysisJob, contextKey: string | null): void {
    if (!contextKey || contextKey !== this.activeContextKey) {
      return;
    }

    this.stop();
    this.trackedSessionId = job.sessionId;
    const message = formatSessionAnalysisStatusMessage(job.status);
    this.options.onStatusChange(message, job.status);

    if (isTerminalAnalysisStatus(job.status)) {
      if (job.status === "completed") {
        void this.options.onCompleted(contextKey);
      }
      return;
    }

    const expectedSeq = this.pollSeq;
    const expectedContextKey = contextKey;
    const sessionId = job.sessionId;

    this.timerId = this.setIntervalFn(() => {
      void this.pollOnce(sessionId, expectedContextKey, expectedSeq);
    }, this.intervalMs);
  }

  async pollOnce(
    sessionId: string,
    expectedContextKey: string,
    expectedSeq: number,
  ): Promise<void> {
    if (
      this.isPollInFlight ||
      this.pollSeq !== expectedSeq ||
      this.activeContextKey !== expectedContextKey ||
      this.trackedSessionId !== sessionId
    ) {
      return;
    }

    if (this.pollsCompleted >= this.maxPolls) {
      this.stop();
      this.options.onStatusChange(ANALYSIS_POLL_TIMEOUT_MESSAGE, "timed_out");
      return;
    }

    this.isPollInFlight = true;
    this.pollsCompleted += 1;

    try {
      const job = await this.options.fetchJobStatus(sessionId);
      if (
        this.pollSeq !== expectedSeq ||
        this.activeContextKey !== expectedContextKey ||
        this.trackedSessionId !== sessionId
      ) {
        return;
      }

      if (!job) {
        this.stop();
        this.options.onStatusChange(null, null);
        return;
      }

      if (isTerminalAnalysisStatus(job.status)) {
        this.stop();
        this.options.onStatusChange(
          formatSessionAnalysisStatusMessage(job.status),
          job.status,
        );
        if (job.status === "completed") {
          await this.options.onCompleted(expectedContextKey);
        }
        return;
      }

      if (this.pollsCompleted >= this.maxPolls) {
        this.stop();
        this.options.onStatusChange(ANALYSIS_POLL_TIMEOUT_MESSAGE, "timed_out");
        return;
      }

      this.options.onStatusChange(
        formatSessionAnalysisStatusMessage(job.status),
        job.status,
      );
    } catch {
      if (
        this.pollSeq === expectedSeq &&
        this.activeContextKey === expectedContextKey &&
        this.trackedSessionId === sessionId &&
        this.pollsCompleted >= this.maxPolls
      ) {
        this.stop();
        this.options.onStatusChange(ANALYSIS_POLL_TIMEOUT_MESSAGE, "timed_out");
      }
      // Transient polling errors are ignored until next interval or maxPolls bound.
    } finally {
      if (this.pollSeq === expectedSeq) {
        this.isPollInFlight = false;
      }
    }
  }
}
