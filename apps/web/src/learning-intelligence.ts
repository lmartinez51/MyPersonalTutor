import type {
  ApiErrorResponse,
  LearningIntelligenceSnapshot,
  LearningPracticeRecommendation,
  LearningRecommendationKind,
} from "@mypersonaltutor/shared";
import type { DataResetEpoch } from "./local-data";
import {
  resolveRecommendationAction,
  type RecommendationNavigationAction,
} from "./workspace-navigation";

export interface LearningIntelligenceLoadGuard {
  readonly loadSeq: number;
  readonly contextKey: string | null;
}

export interface LearningIntelligenceUiState {
  readonly contextKey: string | null;
  readonly snapshot: LearningIntelligenceSnapshot | null;
  readonly isLoading: boolean;
  readonly loadSeq: number;
  readonly error: string | null;
}

export interface LearningIntelligenceHttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type LearningIntelligenceFetchFn = (
  input: string,
  init?: RequestInit,
) => Promise<LearningIntelligenceHttpResponse>;

export function buildLearningIntelligenceContextKey(
  learnerId: string | null,
  learningPathId: string | null,
): string | null {
  if (!learnerId || !learningPathId) {
    return null;
  }
  return `${learnerId}:${learningPathId}`;
}

export function buildLearningIntelligenceUrl(
  learnerId: string,
  pathId: string,
): string {
  return `/api/learners/${learnerId}/paths/${pathId}/learning-intelligence`;
}

export function formatLearningFocusHeading(
  targetLanguage: string | null | undefined,
): string {
  const trimmed = targetLanguage?.trim();
  return trimmed ? `Learning Focus — ${trimmed}` : "Learning Focus";
}

export function formatRecommendationKindLabel(
  kind: LearningRecommendationKind,
): string {
  switch (kind) {
    case "recurring_error_practice":
      return "Recurring Error";
    case "vocabulary_recall":
      return "Vocabulary Recall";
    case "strength_extension":
      return "Strength Extension";
  }
}

export function formatLearningFocusMetricsSummary(
  snapshot: LearningIntelligenceSnapshot | null,
): string | null {
  if (!snapshot) {
    return null;
  }

  const activeObservationCount =
    snapshot.observations.recurringErrors.length +
    snapshot.observations.demonstratedStrengths.length +
    snapshot.observations.learningStrategies.length;
  const { activeCount, dueCount, recentReviews } = snapshot.vocabulary;

  if (
    activeObservationCount === 0 &&
    activeCount === 0 &&
    recentReviews.total === 0
  ) {
    return null;
  }

  const parts: string[] = [];
  if (dueCount > 0) {
    parts.push(`${dueCount} due vocabulary`);
  } else if (activeCount > 0) {
    parts.push(`${activeCount} active vocabulary`);
  }
  if (recentReviews.total > 0) {
    const label = recentReviews.total === 1 ? "review" : "reviews";
    parts.push(
      `${recentReviews.total} ${label} (${recentReviews.windowDays}d)`,
    );
  }
  if (activeObservationCount > 0) {
    const label =
      activeObservationCount === 1
        ? "active observation"
        : "active observations";
    parts.push(`${activeObservationCount} ${label}`);
  }
  return parts.join(" · ");
}

export function getLearningFocusEmptyStateMessage(
  state: Pick<LearningIntelligenceUiState, "isLoading" | "snapshot" | "error">,
  targetLanguage: string | null | undefined,
): string {
  if (!targetLanguage) {
    return "Select a learner and learning path to view targeted practice suggestions.";
  }
  if (state.isLoading && !state.snapshot) {
    return `Loading ${targetLanguage} learning focus…`;
  }
  if (state.error && !state.snapshot) {
    return "";
  }
  return `No targeted practice focus for ${targetLanguage} yet. Complete practice sessions or add vocabulary to build personalized recommendations.`;
}

export function createInitialLearningIntelligenceState(
  contextKey: string | null = null,
): LearningIntelligenceUiState {
  return {
    contextKey,
    snapshot: null,
    isLoading: false,
    loadSeq: 0,
    error: null,
  };
}

/**
 * Reset snapshot, loading, and error state whenever the active learner/path
 * context changes or all local data is deleted. Increments `loadSeq` so any
 * in-flight response from a prior context is discarded.
 */
export function resetLearningIntelligenceForContext(
  state: LearningIntelligenceUiState,
  contextKey: string | null,
): LearningIntelligenceUiState {
  return {
    contextKey,
    snapshot: null,
    isLoading: false,
    loadSeq: state.loadSeq + 1,
    error: null,
  };
}

export function beginLearningIntelligenceLoad(
  state: LearningIntelligenceUiState,
  contextKey: string | null,
): {
  nextState: LearningIntelligenceUiState;
  guard: LearningIntelligenceLoadGuard;
} {
  const nextLoadSeq = state.loadSeq + 1;
  const contextChanged = state.contextKey !== contextKey;
  return {
    nextState: {
      contextKey,
      snapshot: contextChanged ? null : state.snapshot,
      isLoading: true,
      loadSeq: nextLoadSeq,
      error: null,
    },
    guard: {
      loadSeq: nextLoadSeq,
      contextKey,
    },
  };
}

export function applyLearningIntelligenceLoaded(
  state: LearningIntelligenceUiState,
  snapshot: LearningIntelligenceSnapshot,
  guard: LearningIntelligenceLoadGuard,
): LearningIntelligenceUiState {
  if (
    state.contextKey !== guard.contextKey ||
    state.loadSeq !== guard.loadSeq
  ) {
    return state;
  }

  const snapshotKey = buildLearningIntelligenceContextKey(
    snapshot.learnerId,
    snapshot.learningPathId,
  );
  if (snapshotKey !== guard.contextKey) {
    return state;
  }

  return {
    ...state,
    snapshot,
    isLoading: false,
    error: null,
  };
}

export function applyLearningIntelligenceLoadFailed(
  state: LearningIntelligenceUiState,
  errorMessage: string,
  guard: LearningIntelligenceLoadGuard,
): LearningIntelligenceUiState {
  if (
    state.contextKey !== guard.contextKey ||
    state.loadSeq !== guard.loadSeq
  ) {
    return state;
  }

  return {
    ...state,
    isLoading: false,
    error: errorMessage,
  };
}

async function readLearningIntelligenceErrorMessage(
  response: LearningIntelligenceHttpResponse,
): Promise<string> {
  try {
    const body = (await response.json()) as ApiErrorResponse;
    if (typeof body?.error?.message === "string" && body.error.message.trim()) {
      return body.error.message;
    }
  } catch {
    // Ignore non-JSON error payloads.
  }
  return `Failed to load learning focus (HTTP ${response.status}).`;
}

export interface LearningIntelligenceControllerOptions {
  fetchFn?: LearningIntelligenceFetchFn | undefined;
  dataResetEpoch: DataResetEpoch;
  onStateChange: (state: LearningIntelligenceUiState) => void;
}

/**
 * Production controller managing read-only Learning Intelligence fetches,
 * learner/path context isolation, stale-response rejection, and post-deletion
 * reset coordination.
 */
export class LearningIntelligenceController {
  private state: LearningIntelligenceUiState =
    createInitialLearningIntelligenceState();
  private readonly fetchFn: LearningIntelligenceFetchFn;
  private readonly dataResetEpoch: DataResetEpoch;
  private readonly onStateChange: (state: LearningIntelligenceUiState) => void;

  constructor(options: LearningIntelligenceControllerOptions) {
    this.fetchFn =
      options.fetchFn ?? ((input, init) => fetch(input, init));
    this.dataResetEpoch = options.dataResetEpoch;
    this.onStateChange = options.onStateChange;
  }

  getState(): LearningIntelligenceUiState {
    return this.state;
  }

  resetForContext(
    learnerId: string | null,
    learningPathId: string | null,
  ): void {
    const nextContextKey = buildLearningIntelligenceContextKey(
      learnerId,
      learningPathId,
    );
    this.state = resetLearningIntelligenceForContext(
      this.state,
      nextContextKey,
    );
    this.onStateChange(this.state);
  }

  async syncAndLoad(
    learnerId: string | null,
    learningPathId: string | null,
  ): Promise<void> {
    const nextContextKey = buildLearningIntelligenceContextKey(
      learnerId,
      learningPathId,
    );
    if (nextContextKey !== this.state.contextKey) {
      this.state = resetLearningIntelligenceForContext(
        this.state,
        nextContextKey,
      );
      this.onStateChange(this.state);
    }

    if (!learnerId || !learningPathId || !nextContextKey) {
      return;
    }

    await this.loadForContext(learnerId, learningPathId);
  }

  async loadForContext(
    learnerId: string | null,
    learningPathId: string | null,
  ): Promise<void> {
    const contextKey = buildLearningIntelligenceContextKey(
      learnerId,
      learningPathId,
    );
    if (!learnerId || !learningPathId || !contextKey) {
      this.resetForContext(null, null);
      return;
    }

    const epoch = this.dataResetEpoch.current;
    const started = beginLearningIntelligenceLoad(this.state, contextKey);
    this.state = started.nextState;
    this.onStateChange(this.state);

    try {
      const response = await this.fetchFn(
        buildLearningIntelligenceUrl(learnerId, learningPathId),
        {
          headers: { Accept: "application/json" },
        },
      );

      if (!this.dataResetEpoch.isCurrent(epoch)) {
        return;
      }

      if (!response.ok) {
        const errorMessage = await readLearningIntelligenceErrorMessage(
          response,
        );
        if (!this.dataResetEpoch.isCurrent(epoch)) {
          return;
        }
        const nextState = applyLearningIntelligenceLoadFailed(
          this.state,
          errorMessage,
          started.guard,
        );
        if (nextState !== this.state) {
          this.state = nextState;
          this.onStateChange(this.state);
        }
        return;
      }

      const payload = (await response.json()) as {
        data?: LearningIntelligenceSnapshot;
      };
      if (!this.dataResetEpoch.isCurrent(epoch)) {
        return;
      }

      if (
        !payload?.data ||
        typeof payload.data.learningPathId !== "string" ||
        !Array.isArray(payload.data.recommendations)
      ) {
        const nextState = applyLearningIntelligenceLoadFailed(
          this.state,
          "Received an unexpected learning focus response.",
          started.guard,
        );
        if (nextState !== this.state) {
          this.state = nextState;
          this.onStateChange(this.state);
        }
        return;
      }

      const nextState = applyLearningIntelligenceLoaded(
        this.state,
        payload.data,
        started.guard,
      );
      if (nextState !== this.state) {
        this.state = nextState;
        this.onStateChange(this.state);
      }
    } catch (error) {
      if (!this.dataResetEpoch.isCurrent(epoch)) {
        return;
      }
      const errorMessage =
        error instanceof Error
          ? error.message
          : "Failed to load learning focus.";
      const nextState = applyLearningIntelligenceLoadFailed(
        this.state,
        errorMessage,
        started.guard,
      );
      if (nextState !== this.state) {
        this.state = nextState;
        this.onStateChange(this.state);
      }
    }
  }
}

export interface MinimalDomElement<TChild = unknown> {
  className: string;
  textContent: string | null;
  type?: string;
  append(...nodes: TChild[]): void;
  replaceChildren(...nodes: TChild[]): void;
  addEventListener?(type: string, listener: () => void): void;
}

export interface MinimalDomDocument<
  TElement extends MinimalDomElement<TElement>,
> {
  createElement(tagName: string): TElement;
}

export interface RenderLearningFocusOptions {
  readonly surface?: "practice" | "progress" | undefined;
  readonly onAction?:
    | ((
        action: RecommendationNavigationAction,
        recommendation: LearningPracticeRecommendation,
      ) => void)
    | undefined;
}

/**
 * Safely renders bounded recommendations into a list container using only
 * `createElement` and `textContent` (never raw HTML string sinks).
 */
export function renderLearningFocusRecommendationsList<
  TElement extends MinimalDomElement<TElement>,
  TList extends Pick<MinimalDomElement<TElement>, "replaceChildren">,
>(
  doc: MinimalDomDocument<TElement>,
  listEl: TList,
  snapshot: LearningIntelligenceSnapshot,
  options?: RenderLearningFocusOptions,
): void {
  const nodes: TElement[] = [];

  for (const recommendation of snapshot.recommendations) {
    const li = doc.createElement("li");
    li.className = "learning-focus-item";

    const header = doc.createElement("div");
    header.className = "learning-focus-item-header";

    const badge = doc.createElement("span");
    badge.className = `learning-focus-badge kind-${recommendation.kind}`;
    badge.textContent = formatRecommendationKindLabel(recommendation.kind);

    const titleEl = doc.createElement("span");
    titleEl.className = "learning-focus-item-title";
    titleEl.textContent = recommendation.title;

    header.append(badge, titleEl);

    const rationaleEl = doc.createElement("p");
    rationaleEl.className = "learning-focus-item-rationale";
    rationaleEl.textContent = recommendation.rationale;

    li.append(header, rationaleEl);

    if (options?.onAction) {
      const action = resolveRecommendationAction(
        recommendation,
        snapshot,
        options.surface ?? "progress",
      );
      const actionsRow = doc.createElement("div");
      actionsRow.className = "learning-focus-item-actions";

      const actionBtn = doc.createElement("button");
      actionBtn.type = "button";
      actionBtn.className = "secondary learning-focus-action-btn";
      actionBtn.textContent = action.label;
      actionBtn.addEventListener?.("click", () => {
        options.onAction?.(action, recommendation);
      });

      actionsRow.append(actionBtn);
      li.append(actionsRow);
    }

    nodes.push(li);
  }

  listEl.replaceChildren(...nodes);
}
