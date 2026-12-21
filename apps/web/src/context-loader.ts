import type {
  ApiErrorResponse,
  LearningPath,
  PracticeSession,
} from "@mypersonaltutor/shared";
import type { DataResetEpoch } from "./local-data";

export interface JsonHttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type ContextFetchFn = (
  input: string,
  init?: RequestInit,
) => Promise<JsonHttpResponse>;

async function readJsonErrorMessage(
  response: JsonHttpResponse,
  fallback: string,
): Promise<string> {
  try {
    const body = (await response.json()) as ApiErrorResponse;
    if (typeof body?.error?.message === "string" && body.error.message.trim()) {
      return body.error.message;
    }
  } catch {
    // Ignore non-JSON error payloads.
  }
  return `${fallback} (HTTP ${response.status}).`;
}

function isValidLearningPathForLearner(
  value: unknown,
  expectedLearnerId: string,
): value is LearningPath {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Partial<LearningPath>;
  return (
    typeof candidate.id === "string" &&
    candidate.id.trim().length > 0 &&
    candidate.learnerId === expectedLearnerId &&
    typeof candidate.targetLanguage === "string" &&
    candidate.targetLanguage.trim().length > 0 &&
    typeof candidate.correctionMode === "string" &&
    (candidate.cefrLevel === null || typeof candidate.cefrLevel === "string")
  );
}

function isValidPracticeSessionForContext(
  value: unknown,
  expectedLearnerId: string,
  expectedPathId: string,
): value is PracticeSession {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Partial<PracticeSession>;
  return (
    typeof candidate.id === "string" &&
    candidate.id.trim().length > 0 &&
    candidate.learnerId === expectedLearnerId &&
    candidate.learningPathId === expectedPathId &&
    typeof candidate.targetLanguage === "string" &&
    typeof candidate.topic === "string" &&
    typeof candidate.status === "string" &&
    typeof candidate.startedAt === "string"
  );
}

// ---------------------------------------------------------------------------
// Learning Paths Loader (Section 7.1)
// ---------------------------------------------------------------------------

export interface LearningPathsLoadState {
  readonly learnerId: string | null;
  readonly paths: readonly LearningPath[];
  readonly isLoading: boolean;
  readonly error: string | null;
  readonly loadSeq: number;
}

export function createInitialLearningPathsLoadState(): LearningPathsLoadState {
  return {
    learnerId: null,
    paths: [],
    isLoading: false,
    error: null,
    loadSeq: 0,
  };
}

export interface LearningPathsLoadResult {
  readonly status: "loaded" | "error" | "ignored" | "empty";
  readonly paths: readonly LearningPath[];
  readonly error: string | null;
}

export interface LearningPathsLoaderOptions {
  fetchFn?: ContextFetchFn | undefined;
  dataResetEpoch: DataResetEpoch;
  onStateChange: (state: LearningPathsLoadState) => void;
}

/**
 * Coordinates learner-scoped learning-path loading with immediate previous-
 * learner invalidation, response-shape & ownership validation, stale-response
 * rejection, error recovery, and retry support.
 */
export class LearningPathsLoadController {
  private state: LearningPathsLoadState = createInitialLearningPathsLoadState();
  private readonly fetchFn: ContextFetchFn;
  private readonly dataResetEpoch: DataResetEpoch;
  private readonly onStateChange: (state: LearningPathsLoadState) => void;

  constructor(options: LearningPathsLoaderOptions) {
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.dataResetEpoch = options.dataResetEpoch;
    this.onStateChange = options.onStateChange;
  }

  getState(): LearningPathsLoadState {
    return this.state;
  }

  reset(learnerId: string | null = null): void {
    this.state = {
      learnerId,
      paths: [],
      isLoading: false,
      error: null,
      loadSeq: this.state.loadSeq + 1,
    };
    this.onStateChange(this.state);
  }

  setPaths(learnerId: string, paths: readonly LearningPath[]): void {
    if (this.state.learnerId !== learnerId) {
      return;
    }
    this.state = {
      ...this.state,
      paths: [...paths],
      error: null,
    };
    this.onStateChange(this.state);
  }

  async load(learnerId: string | null): Promise<LearningPathsLoadResult> {
    if (!learnerId) {
      this.reset(null);
      return { status: "empty", paths: [], error: null };
    }

    const epoch = this.dataResetEpoch.current;
    const requestSeq = this.state.loadSeq + 1;
    const learnerChanged = this.state.learnerId !== learnerId;

    // Immediately invalidate prior learner's paths on context change.
    this.state = {
      learnerId,
      paths: learnerChanged ? [] : this.state.paths,
      isLoading: true,
      error: null,
      loadSeq: requestSeq,
    };
    this.onStateChange(this.state);

    const isStillCurrent = (): boolean =>
      this.dataResetEpoch.isCurrent(epoch) &&
      this.state.loadSeq === requestSeq &&
      this.state.learnerId === learnerId;

    try {
      const response = await this.fetchFn(`/api/learners/${learnerId}/paths`, {
        headers: { Accept: "application/json" },
      });

      if (!isStillCurrent()) {
        return { status: "ignored", paths: [], error: null };
      }

      if (!response.ok) {
        const errorMessage = await readJsonErrorMessage(
          response,
          "Failed to load learning paths",
        );
        if (!isStillCurrent()) {
          return { status: "ignored", paths: [], error: null };
        }
        this.state = {
          ...this.state,
          paths: [],
          isLoading: false,
          error: errorMessage,
        };
        this.onStateChange(this.state);
        return { status: "error", paths: [], error: errorMessage };
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!isStillCurrent()) {
        return { status: "ignored", paths: [], error: null };
      }

      const data =
        payload && typeof payload === "object"
          ? (payload as { data?: unknown }).data
          : undefined;

      if (
        !Array.isArray(data) ||
        !data.every((item) => isValidLearningPathForLearner(item, learnerId))
      ) {
        const errorMessage =
          "Received an unexpected learning paths response. Please try again.";
        this.state = {
          ...this.state,
          paths: [],
          isLoading: false,
          error: errorMessage,
        };
        this.onStateChange(this.state);
        return { status: "error", paths: [], error: errorMessage };
      }

      this.state = {
        ...this.state,
        paths: data,
        isLoading: false,
        error: null,
      };
      this.onStateChange(this.state);
      return { status: "loaded", paths: data, error: null };
    } catch (error) {
      if (!isStillCurrent()) {
        return { status: "ignored", paths: [], error: null };
      }
      const errorMessage =
        error instanceof Error && error.message.trim()
          ? error.message
          : "Network error while loading learning paths.";
      this.state = {
        ...this.state,
        paths: [],
        isLoading: false,
        error: errorMessage,
      };
      this.onStateChange(this.state);
      return { status: "error", paths: [], error: errorMessage };
    }
  }
}

// ---------------------------------------------------------------------------
// Recent Sessions / Session History Loader (Section 7)
// ---------------------------------------------------------------------------

export interface RecentSessionsLoadState {
  readonly contextKey: string | null;
  readonly sessions: readonly PracticeSession[];
  readonly isLoading: boolean;
  readonly error: string | null;
  readonly loadSeq: number;
}

export function buildRecentSessionsContextKey(
  learnerId: string | null,
  learningPathId: string | null,
): string | null {
  if (!learnerId || !learningPathId) {
    return null;
  }
  return `${learnerId}:${learningPathId}`;
}

export function createInitialRecentSessionsLoadState(): RecentSessionsLoadState {
  return {
    contextKey: null,
    sessions: [],
    isLoading: false,
    error: null,
    loadSeq: 0,
  };
}

export interface RecentSessionsLoaderOptions {
  fetchFn?: ContextFetchFn | undefined;
  dataResetEpoch: DataResetEpoch;
  onStateChange: (state: RecentSessionsLoadState) => void;
}

/**
 * Coordinates learner/path-scoped session history loading.
 *
 * Guarantees that:
 * 1. Switching learners or learning paths immediately clears old sessions.
 * 2. Loading state is shown while fetching.
 * 3. Out-of-order or post-reset responses are discarded.
 * 4. Network, HTTP, or malformed-JSON failures surface a recoverable error
 *    and never leave stale prior-context sessions visible.
 */
export class RecentSessionsLoadController {
  private state: RecentSessionsLoadState =
    createInitialRecentSessionsLoadState();
  private readonly fetchFn: ContextFetchFn;
  private readonly dataResetEpoch: DataResetEpoch;
  private readonly onStateChange: (state: RecentSessionsLoadState) => void;

  constructor(options: RecentSessionsLoaderOptions) {
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.dataResetEpoch = options.dataResetEpoch;
    this.onStateChange = options.onStateChange;
  }

  getState(): RecentSessionsLoadState {
    return this.state;
  }

  resetForContext(
    learnerId: string | null,
    learningPathId: string | null,
  ): void {
    const contextKey = buildRecentSessionsContextKey(learnerId, learningPathId);
    this.state = {
      contextKey,
      sessions: [],
      isLoading: false,
      error: null,
      loadSeq: this.state.loadSeq + 1,
    };
    this.onStateChange(this.state);
  }

  async loadForContext(
    learnerId: string | null,
    learningPathId: string | null,
  ): Promise<void> {
    const contextKey = buildRecentSessionsContextKey(learnerId, learningPathId);
    if (!learnerId || !learningPathId || !contextKey) {
      this.resetForContext(null, null);
      return;
    }

    const epoch = this.dataResetEpoch.current;
    const requestSeq = this.state.loadSeq + 1;
    const contextChanged = this.state.contextKey !== contextKey;

    // Immediately clear prior-context sessions so stale rows can never remain visible.
    this.state = {
      contextKey,
      sessions: contextChanged ? [] : this.state.sessions,
      isLoading: true,
      error: null,
      loadSeq: requestSeq,
    };
    this.onStateChange(this.state);

    const isStillCurrent = (): boolean =>
      this.dataResetEpoch.isCurrent(epoch) &&
      this.state.loadSeq === requestSeq &&
      this.state.contextKey === contextKey;

    try {
      const query = new URLSearchParams({
        learnerId,
        learningPathId,
      });
      const response = await this.fetchFn(`/api/sessions?${query.toString()}`, {
        headers: { Accept: "application/json" },
      });

      if (!isStillCurrent()) {
        return;
      }

      if (!response.ok) {
        const errorMessage = await readJsonErrorMessage(
          response,
          "Failed to load session history",
        );
        if (!isStillCurrent()) {
          return;
        }
        this.state = {
          ...this.state,
          isLoading: false,
          error: errorMessage,
        };
        this.onStateChange(this.state);
        return;
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!isStillCurrent()) {
        return;
      }

      const data =
        payload && typeof payload === "object"
          ? (payload as { data?: unknown }).data
          : undefined;

      if (
        !Array.isArray(data) ||
        !data.every((item) =>
          isValidPracticeSessionForContext(item, learnerId, learningPathId),
        )
      ) {
        this.state = {
          ...this.state,
          isLoading: false,
          error:
            "Received an unexpected session history response. Please try again.",
        };
        this.onStateChange(this.state);
        return;
      }

      this.state = {
        ...this.state,
        sessions: data,
        isLoading: false,
        error: null,
      };
      this.onStateChange(this.state);
    } catch (error) {
      if (!isStillCurrent()) {
        return;
      }
      const errorMessage =
        error instanceof Error && error.message.trim()
          ? error.message
          : "Network error while loading session history.";
      this.state = {
        ...this.state,
        isLoading: false,
        error: errorMessage,
      };
      this.onStateChange(this.state);
    }
  }
}
