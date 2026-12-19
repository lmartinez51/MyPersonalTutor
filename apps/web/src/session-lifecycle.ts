import type { PracticeSession } from "@mypersonaltutor/shared";

/** Client heartbeat cadence matching the server's 30-second liveness schedule. */
export const SESSION_HEARTBEAT_INTERVAL_MS = 30_000;

export interface SessionHeartbeatControllerOptions<TTimer = number> {
  intervalMs?: number | undefined;
  sendHeartbeat: (sessionId: string) => Promise<void> | void;
  setIntervalFn?: (callback: () => void, intervalMs: number) => TTimer;
  clearIntervalFn?: (timerId: TTimer) => void;
}

/**
 * Manages the periodic liveness heartbeat for a single persisted active
 * practice session, ensuring stale callbacks cannot affect subsequent sessions
 * and transient network errors do not interrupt an active voice conversation.
 */
export class PracticeSessionHeartbeatController<TTimer = number> {
  private readonly intervalMs: number;
  private readonly sendHeartbeat: (sessionId: string) => Promise<void> | void;
  private readonly setIntervalFn: (
    callback: () => void,
    intervalMs: number,
  ) => TTimer;
  private readonly clearIntervalFn: (timerId: TTimer) => void;

  private activeSessionId: string | null = null;
  private timerId: TTimer | null = null;
  private generation = 0;

  constructor(options: SessionHeartbeatControllerOptions<TTimer>) {
    this.intervalMs = options.intervalMs ?? SESSION_HEARTBEAT_INTERVAL_MS;
    this.sendHeartbeat = options.sendHeartbeat;
    this.setIntervalFn =
      options.setIntervalFn ??
      ((callback, ms) => window.setInterval(callback, ms) as unknown as TTimer);
    this.clearIntervalFn =
      options.clearIntervalFn ??
      ((id) => window.clearInterval(id as unknown as number));
  }

  get currentSessionId(): string | null {
    return this.activeSessionId;
  }

  get isRunning(): boolean {
    return this.timerId !== null;
  }

  start(sessionId: string): void {
    this.stop();
    const generation = ++this.generation;
    this.activeSessionId = sessionId;
    this.timerId = this.setIntervalFn(() => {
      if (
        this.activeSessionId !== sessionId ||
        this.generation !== generation
      ) {
        return;
      }
      Promise.resolve(this.sendHeartbeat(sessionId)).catch(() => undefined);
    }, this.intervalMs);
  }

  stop(): void {
    this.generation += 1;
    this.activeSessionId = null;
    if (this.timerId !== null) {
      const timerToClear = this.timerId;
      this.timerId = null;
      this.clearIntervalFn(timerToClear);
    }
  }
}

/**
 * Format a clear user-facing status label for a practice session row,
 * distinguishing normal completions from interrupted/recovered sessions while
 * handling historical rows with a null endReason sensibly.
 */
export function formatPracticeSessionStatusLabel(
  session: Pick<PracticeSession, "status" | "endReason">,
): string {
  switch (session.status) {
    case "completed":
      return "Completed";
    case "cancelled":
      if (
        session.endReason === "unexpected_disconnect" ||
        session.endReason === "stale_recovery"
      ) {
        return "Interrupted";
      }
      return "Cancelled";
    case "active":
      return "Active";
    case "planned":
      return "Planned";
  }
}
