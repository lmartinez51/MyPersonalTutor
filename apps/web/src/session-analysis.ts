import type {
  FinalizePracticeSessionRequest,
  FinalizePracticeSessionResponse,
  SessionLearningAnalysisJob,
  SessionLearningAnalysisStatus,
  SessionTranscriptMessage,
} from "@mypersonaltutor/shared";
import type { TranscriptMessage } from "./transcript";

export const ANALYSIS_POLL_INTERVAL_MS = 2_500;
export const ANALYSIS_MAX_POLL_ATTEMPTS = 60;

export function buildSessionFinalizeUrl(sessionId: string): string {
  return `/api/sessions/${sessionId}/finalize`;
}

export function buildSessionAnalysisStatusUrl(sessionId: string): string {
  return `/api/sessions/${sessionId}/analysis`;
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
  snapshot(): SessionTranscriptMessage[] {
    const result: SessionTranscriptMessage[] = [];
    for (const msg of this.orderedMessages) {
      const trimmed = msg.text.trim();
      if (trimmed.length === 0) {
        continue;
      }
      result.push({
        role: msg.role,
        text: trimmed,
      });
    }
    return result;
  }
}

export interface SessionFinalizationCoordinatorOptions {
  finalizeRequest: (
    sessionId: string,
    payload: FinalizePracticeSessionRequest,
  ) => Promise<FinalizePracticeSessionResponse | null>;
}

/**
 * Guarantees that each persisted practice session is finalized at most once
 * from the browser (preventing duplicate submissions from Stop/disconnect races)
 * and sends the snapshotted ordered transcript atomically.
 */
export class SessionFinalizationCoordinator {
  private readonly finalizedSessionIds = new Set<string>();

  constructor(private readonly options: SessionFinalizationCoordinatorOptions) {}

  hasFinalized(sessionId: string): boolean {
    return this.finalizedSessionIds.has(sessionId);
  }

  async finalize(
    sessionId: string,
    status: "completed" | "cancelled",
    transcript: readonly SessionTranscriptMessage[],
  ): Promise<FinalizePracticeSessionResponse | null> {
    if (this.finalizedSessionIds.has(sessionId)) {
      return null;
    }
    this.finalizedSessionIds.add(sessionId);

    const payload: FinalizePracticeSessionRequest = {
      status,
      transcript: transcript.map((item) => ({
        role: item.role,
        text: item.text,
      })),
    };

    try {
      return await this.options.finalizeRequest(sessionId, payload);
    } catch {
      return null;
    }
  }
}

export interface SessionAnalysisPollerOptions<TTimer = number> {
  fetchJobStatus: (
    sessionId: string,
  ) => Promise<SessionLearningAnalysisJob | null>;
  onStatusChange: (
    message: string | null,
    status: SessionLearningAnalysisStatus | null,
  ) => void;
  onCompleted: (contextKey: string) => Promise<void> | void;
  intervalMs?: number | undefined;
  maxPolls?: number | undefined;
  setIntervalFn?: (callback: () => void, intervalMs: number) => TTimer;
  clearIntervalFn?: (timerId: TTimer) => void;
}

/**
 * Bounded, context-guarded job status poller for post-session AI learning
 * analysis. Stops automatically at terminal status, on context switches, or on
 * page unload, and ignores stale responses from prior sessions or paths.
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

      this.options.onStatusChange(
        formatSessionAnalysisStatusMessage(job.status),
        job.status,
      );

      if (isTerminalAnalysisStatus(job.status)) {
        this.stop();
        if (job.status === "completed") {
          await this.options.onCompleted(expectedContextKey);
        }
      }
    } catch {
      // Transient polling errors are ignored until next interval or maxPolls bound.
    } finally {
      if (this.pollSeq === expectedSeq) {
        this.isPollInFlight = false;
      }
    }
  }
}
