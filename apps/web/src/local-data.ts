import {
  DELETE_ALL_DATA_CONFIRMATION_TEXT,
  type ApiErrorResponse,
  type DeleteAllLocalDataRequest,
  type DeleteAllLocalDataResponse,
} from "@mypersonaltutor/shared";

export const LOCAL_DATA_EXPORT_URL = "/api/data/export";
export const LOCAL_DATA_DELETE_URL = "/api/data";

export interface LocalDataHttpResponse {
  ok: boolean;
  status: number;
  headers?: {
    get(name: string): string | null;
  };
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type LocalDataFetchFn = (
  input: string,
  init?: RequestInit,
) => Promise<LocalDataHttpResponse>;

/**
 * Monotonic generation counter advanced whenever all local learner data is reset.
 * Asynchronous UI loaders and mutations capture `current` before awaiting network
 * calls and discard responses if `isCurrent(captured)` is false.
 */
export class DataResetEpoch {
  private epoch = 0;

  get current(): number {
    return this.epoch;
  }

  advance(): number {
    this.epoch += 1;
    return this.epoch;
  }

  isCurrent(capturedEpoch: number): boolean {
    return this.epoch === capturedEpoch;
  }
}

export interface LocalDataControlsState {
  readonly isExporting: boolean;
  readonly exportNotice: string | null;
  readonly exportError: string | null;
  readonly deleteConfirmOpen: boolean;
  readonly deleteConfirmationInput: string;
  readonly isDeleting: boolean;
  readonly deleteError: string | null;
  readonly deleteNotice: string | null;
  readonly reloadError: string | null;
}

export function createInitialLocalDataControlsState(): LocalDataControlsState {
  return {
    isExporting: false,
    exportNotice: null,
    exportError: null,
    deleteConfirmOpen: false,
    deleteConfirmationInput: "",
    isDeleting: false,
    deleteError: null,
    deleteNotice: null,
    reloadError: null,
  };
}

export function buildLocalDataExportFilename(date: Date = new Date()): string {
  const isoDate = date.toISOString().slice(0, 10);
  return `mypersonaltutor-export-${isoDate}.json`;
}

export function extractExportFilenameFromHeader(
  contentDisposition: string | null | undefined,
  fallbackDate: Date = new Date(),
): string {
  if (contentDisposition) {
    const match = /filename="?([A-Za-z0-9._-]+\.json)"?/i.exec(
      contentDisposition,
    );
    if (match?.[1]) {
      return match[1];
    }
  }
  return buildLocalDataExportFilename(fallbackDate);
}

export function isDeleteAllDataConfirmationValid(input: string): boolean {
  return input === DELETE_ALL_DATA_CONFIRMATION_TEXT;
}

export function canStartLocalDataExport(
  state: LocalDataControlsState,
): boolean {
  return !state.isExporting && !state.isDeleting;
}

export function canTriggerDeleteAllData(
  state: LocalDataControlsState,
  isVoiceBusy: boolean,
): boolean {
  return !isVoiceBusy && !state.isDeleting && !state.isExporting;
}

export const DELETE_BLOCKED_BY_IN_FLIGHT_MUTATIONS_MESSAGE =
  "A save or update is still completing. Deletion will be available as soon as it finishes.";

export function canConfirmDeleteAllData(
  state: LocalDataControlsState,
  isVoiceBusy: boolean,
  hasInFlightMutations = false,
): boolean {
  return (
    state.deleteConfirmOpen &&
    !isVoiceBusy &&
    !state.isDeleting &&
    !state.isExporting &&
    !hasInFlightMutations &&
    isDeleteAllDataConfirmationValid(state.deleteConfirmationInput)
  );
}

export type LearnerDataMutationKind =
  | "learner_profile"
  | "learner_context"
  | "learning_path_settings"
  | "vocabulary_mutation"
  | "vocabulary_review"
  | "session_summary"
  | "observation_mutation"
  | "practice_session_create"
  | "practice_session_heartbeat"
  | "session_finalization"
  | "session_finalization_retry"
  | "voice_session_start"
  | "pending_finalization_discard";

/**
 * Authoritative frontend deletion-in-progress mutation lock derived directly
 * from `LocalDataControlsState.isDeleting` (never from visual button state).
 */
export function isLearnerDataMutationLocked(
  state: Pick<LocalDataControlsState, "isDeleting">,
): boolean {
  return state.isDeleting;
}

export function canPerformLearnerDataMutation(
  state: Pick<LocalDataControlsState, "isDeleting">,
  _kind?: LearnerDataMutationKind,
): boolean {
  return !isLearnerDataMutationLocked(state);
}

export interface LearnerDataMutationLease {
  readonly id: number;
  readonly kind: LearnerDataMutationKind;
  readonly isReleased: boolean;
  release(): void;
}

export type GuardedSyncExecutionResult<T> =
  | { executed: true; value: T }
  | { executed: false };

export interface LearnerDataMutationGuardOptions {
  onChange?: (() => void) | undefined;
}

export interface LearnerDataMutationGuard {
  isLocked(): boolean;
  hasInFlightMutations(): boolean;
  getInFlightMutationCount(): number;
  getInFlightMutationKinds(): readonly LearnerDataMutationKind[];
  canBeginDeletion(): boolean;
  canMutate(kind: LearnerDataMutationKind): boolean;
  acquireLease(kind: LearnerDataMutationKind): LearnerDataMutationLease | null;
  run<T>(
    kind: LearnerDataMutationKind,
    action: () => T,
  ): GuardedSyncExecutionResult<T>;
  runAsync<T>(
    kind: LearnerDataMutationKind,
    action: () => Promise<T>,
  ): Promise<GuardedSyncExecutionResult<T>>;
}

/**
 * Centralized handler-level coordination guard ensuring:
 * 1. No learner-owned mutation, context change, retry submission, or voice
 *    startup can acquire a lease while full local-data deletion is active.
 * 2. Every in-flight learner-owned write holds an atomic, idempotently-released
 *    lease so deletion cannot start until all active write requests complete.
 */
export function createLearnerDataMutationGuard(
  getState: () => Pick<LocalDataControlsState, "isDeleting">,
  options: LearnerDataMutationGuardOptions = {},
): LearnerDataMutationGuard {
  const activeLeases = new Map<number, LearnerDataMutationKind>();
  let nextLeaseId = 1;

  const isLocked = (): boolean => isLearnerDataMutationLocked(getState());

  const notifyChange = (): void => {
    options.onChange?.();
  };

  const acquireLease = (
    kind: LearnerDataMutationKind,
  ): LearnerDataMutationLease | null => {
    if (!canPerformLearnerDataMutation(getState(), kind)) {
      return null;
    }

    const id = nextLeaseId;
    nextLeaseId += 1;
    activeLeases.set(id, kind);
    let released = false;
    notifyChange();

    return {
      id,
      kind,
      get isReleased(): boolean {
        return released;
      },
      release: (): void => {
        if (released) {
          return;
        }
        released = true;
        activeLeases.delete(id);
        notifyChange();
      },
    };
  };

  return {
    isLocked,
    hasInFlightMutations: () => activeLeases.size > 0,
    getInFlightMutationCount: () => activeLeases.size,
    getInFlightMutationKinds: () => Array.from(activeLeases.values()),
    canBeginDeletion: () => !isLocked() && activeLeases.size === 0,
    canMutate: (kind) => canPerformLearnerDataMutation(getState(), kind),
    acquireLease,
    run: <T>(
      kind: LearnerDataMutationKind,
      action: () => T,
    ): GuardedSyncExecutionResult<T> => {
      const lease = acquireLease(kind);
      if (!lease) {
        return { executed: false };
      }
      try {
        return { executed: true, value: action() };
      } finally {
        lease.release();
      }
    },
    runAsync: async <T>(
      kind: LearnerDataMutationKind,
      action: () => Promise<T>,
    ): Promise<GuardedSyncExecutionResult<T>> => {
      const lease = acquireLease(kind);
      if (!lease) {
        return { executed: false };
      }
      try {
        return { executed: true, value: await action() };
      } finally {
        lease.release();
      }
    },
  };
}

export function canStartVoiceSessionWithLocalData(
  state: LocalDataControlsState,
): boolean {
  return canPerformLearnerDataMutation(state, "voice_session_start");
}

export function beginLocalDataExport(state: LocalDataControlsState): {
  allowed: boolean;
  nextState: LocalDataControlsState;
} {
  if (!canStartLocalDataExport(state)) {
    return { allowed: false, nextState: state };
  }
  return {
    allowed: true,
    nextState: {
      ...state,
      isExporting: true,
      exportNotice: null,
      exportError: null,
    },
  };
}

export function applyLocalDataExportSucceeded(
  state: LocalDataControlsState,
  filename: string,
): LocalDataControlsState {
  return {
    ...state,
    isExporting: false,
    exportError: null,
    exportNotice: `Exported local learner data to ${filename}.`,
  };
}

export function applyLocalDataExportFailed(
  state: LocalDataControlsState,
  errorMessage: string,
): LocalDataControlsState {
  return {
    ...state,
    isExporting: false,
    exportNotice: null,
    exportError: errorMessage,
  };
}

export function openDeleteAllDataConfirmation(
  state: LocalDataControlsState,
  isVoiceBusy: boolean,
): LocalDataControlsState {
  if (!canTriggerDeleteAllData(state, isVoiceBusy)) {
    return state;
  }
  return {
    ...state,
    deleteConfirmOpen: true,
    deleteConfirmationInput: "",
    deleteError: null,
    deleteNotice: null,
    reloadError: null,
  };
}

export function updateDeleteAllDataInput(
  state: LocalDataControlsState,
  value: string,
): LocalDataControlsState {
  if (state.isDeleting || state.isExporting) {
    return state;
  }
  return {
    ...state,
    deleteConfirmationInput: value,
    deleteError: null,
  };
}

export function cancelDeleteAllDataConfirmation(
  state: LocalDataControlsState,
): LocalDataControlsState {
  if (state.isDeleting) {
    return state;
  }
  return {
    ...state,
    deleteConfirmOpen: false,
    deleteConfirmationInput: "",
    deleteError: null,
  };
}

export type BeginDeleteAllDataResult =
  | {
      allowed: false;
      blockedByInFlightMutations: boolean;
      nextState: LocalDataControlsState;
    }
  | {
      allowed: true;
      blockedByInFlightMutations: false;
      payload: DeleteAllLocalDataRequest;
      nextState: LocalDataControlsState;
    };

export function beginDeleteAllData(
  state: LocalDataControlsState,
  isVoiceBusy: boolean,
  hasInFlightMutations = false,
): BeginDeleteAllDataResult {
  if (
    !state.deleteConfirmOpen ||
    isVoiceBusy ||
    state.isDeleting ||
    state.isExporting ||
    !isDeleteAllDataConfirmationValid(state.deleteConfirmationInput)
  ) {
    return {
      allowed: false,
      blockedByInFlightMutations: false,
      nextState: state,
    };
  }
  if (hasInFlightMutations) {
    return {
      allowed: false,
      blockedByInFlightMutations: true,
      nextState: {
        ...state,
        deleteError: DELETE_BLOCKED_BY_IN_FLIGHT_MUTATIONS_MESSAGE,
      },
    };
  }
  return {
    allowed: true,
    blockedByInFlightMutations: false,
    payload: { confirmationText: DELETE_ALL_DATA_CONFIRMATION_TEXT },
    nextState: {
      ...state,
      isDeleting: true,
      deleteError: null,
      deleteNotice: null,
      reloadError: null,
    },
  };
}

export function clearDeleteBlockedByInFlightMutationsError(
  state: LocalDataControlsState,
): LocalDataControlsState {
  if (state.deleteError !== DELETE_BLOCKED_BY_IN_FLIGHT_MUTATIONS_MESSAGE) {
    return state;
  }
  return {
    ...state,
    deleteError: null,
  };
}

export function applyDeleteAllDataFailed(
  state: LocalDataControlsState,
  errorMessage: string,
): LocalDataControlsState {
  return {
    ...state,
    isDeleting: false,
    deleteConfirmOpen: true,
    deleteNotice: null,
    deleteError: errorMessage,
  };
}

export function formatDeleteAllDataSuccessMessage(
  response: DeleteAllLocalDataResponse,
): string {
  const count = response.deletedLearnerCount;
  if (count === 0) {
    return "Local learner data cleared (no saved learner profiles were present). You can create a new learner profile above.";
  }
  const label = count === 1 ? "1 learner profile" : `${count} learner profiles`;
  return `Deleted all local learner data (${label} and associated learning records removed). You can create a new learner profile above.`;
}

export function applyDeleteAllDataSucceeded(
  state: LocalDataControlsState,
  response: DeleteAllLocalDataResponse,
): LocalDataControlsState {
  return {
    ...state,
    deleteConfirmOpen: false,
    deleteConfirmationInput: "",
    isDeleting: false,
    deleteError: null,
    reloadError: null,
    deleteNotice: formatDeleteAllDataSuccessMessage(response),
  };
}

export function applyDeleteAllDataReloadFailed(
  state: LocalDataControlsState,
  errorMessage: string,
): LocalDataControlsState {
  return {
    ...state,
    reloadError: `Your local data was deleted, but refreshing the learner list failed (${errorMessage}). Use Retry Refresh or reload the page.`,
  };
}

export function clearDeleteAllDataReloadError(
  state: LocalDataControlsState,
): LocalDataControlsState {
  if (state.reloadError === null) {
    return state;
  }
  return {
    ...state,
    reloadError: null,
  };
}

async function readSafeApiErrorMessage(
  response: LocalDataHttpResponse,
  fallbackMessage: string,
): Promise<string> {
  try {
    const body = (await response.json()) as ApiErrorResponse;
    if (typeof body?.error?.message === "string" && body.error.message.trim()) {
      return body.error.message;
    }
  } catch {
    // Ignore non-JSON error responses.
  }
  return fallbackMessage;
}

export type LocalDataExportOutcome =
  | { ok: true; filename: string }
  | { ok: false; errorMessage: string };

export async function executeLocalDataExport(options: {
  fetchFn?: LocalDataFetchFn | undefined;
  triggerDownload: (filename: string, jsonText: string) => void;
  nowProvider?: (() => Date) | undefined;
}): Promise<LocalDataExportOutcome> {
  const fetchFn: LocalDataFetchFn =
    options.fetchFn ?? ((input, init) => fetch(input, init));
  const nowProvider = options.nowProvider ?? (() => new Date());

  try {
    const response = await fetchFn(LOCAL_DATA_EXPORT_URL, {
      method: "GET",
      headers: { Accept: "application/json" },
    });

    if (!response.ok) {
      const errorMessage = await readSafeApiErrorMessage(
        response,
        "Could not export local data. Please try again.",
      );
      return { ok: false, errorMessage };
    }

    const jsonText = await response.text();
    const filename = extractExportFilenameFromHeader(
      response.headers?.get("content-disposition"),
      nowProvider(),
    );
    options.triggerDownload(filename, jsonText);
    return { ok: true, filename };
  } catch {
    return {
      ok: false,
      errorMessage: "Could not export local data due to a network error.",
    };
  }
}

export type DeleteAllLocalDataOutcome =
  | { ok: true; data: DeleteAllLocalDataResponse }
  | { ok: false; status: number | null; errorMessage: string };

export async function executeDeleteAllLocalData(options: {
  confirmationText: string;
  fetchFn?: LocalDataFetchFn | undefined;
}): Promise<DeleteAllLocalDataOutcome> {
  if (!isDeleteAllDataConfirmationValid(options.confirmationText)) {
    return {
      ok: false,
      status: null,
      errorMessage: `Type "${DELETE_ALL_DATA_CONFIRMATION_TEXT}" to confirm deletion.`,
    };
  }

  const fetchFn: LocalDataFetchFn =
    options.fetchFn ?? ((input, init) => fetch(input, init));

  try {
    const response = await fetchFn(LOCAL_DATA_DELETE_URL, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        confirmationText: DELETE_ALL_DATA_CONFIRMATION_TEXT,
      } satisfies DeleteAllLocalDataRequest),
    });

    if (!response.ok) {
      const fallback =
        response.status === 409
          ? "Cannot delete all local data while an active practice session is in progress. Please end active practice sessions first."
          : "Could not delete local data. Please try again.";
      const errorMessage = await readSafeApiErrorMessage(response, fallback);
      return { ok: false, status: response.status, errorMessage };
    }

    const body = (await response.json()) as {
      data?: DeleteAllLocalDataResponse;
    };
    if (
      !body?.data ||
      typeof body.data.deletedLearnerCount !== "number" ||
      typeof body.data.deletedAt !== "string"
    ) {
      return {
        ok: false,
        status: response.status,
        errorMessage: "Received an unexpected response while deleting local data.",
      };
    }

    return { ok: true, data: body.data };
  } catch {
    return {
      ok: false,
      status: null,
      errorMessage: "Could not delete local data due to a network error.",
    };
  }
}

export type ReloadAfterDeleteResult =
  | { ok: true }
  | { ok: false; errorMessage: string };

export interface ConfirmedDeleteAllDataFlowResult {
  started: boolean;
  deleted: boolean;
  reloadFailed: boolean;
  blockedByInFlightMutations: boolean;
  nextState: LocalDataControlsState;
}

/**
 * Coordinates confirmed full-data deletion with serialized state guards,
 * atomic zero-in-flight-mutation verification before transitioning into
 * `isDeleting = true`, complete post-confirmation in-memory reset, and
 * truthful reload-failure recovery.
 */
export async function executeConfirmedDeleteAllDataFlow(options: {
  getState: () => LocalDataControlsState;
  setState: (state: LocalDataControlsState) => void;
  isVoiceBusy: () => boolean;
  hasInFlightMutations?: (() => boolean) | undefined;
  mutationGuard?:
    | Pick<LearnerDataMutationGuard, "hasInFlightMutations">
    | undefined;
  executeDelete?: (
    confirmationText: string,
  ) => Promise<DeleteAllLocalDataOutcome>;
  resetAllLocalState: () => void;
  reloadLearners: () => Promise<ReloadAfterDeleteResult>;
}): Promise<ConfirmedDeleteAllDataFlowResult> {
  const inFlightMutations =
    options.hasInFlightMutations?.() ??
    options.mutationGuard?.hasInFlightMutations() ??
    false;
  const started = beginDeleteAllData(
    options.getState(),
    options.isVoiceBusy(),
    inFlightMutations,
  );
  options.setState(started.nextState);
  if (!started.allowed) {
    return {
      started: false,
      deleted: false,
      reloadFailed: false,
      blockedByInFlightMutations: started.blockedByInFlightMutations,
      nextState: started.nextState,
    };
  }

  const executeDelete =
    options.executeDelete ??
    ((confirmationText: string) =>
      executeDeleteAllLocalData({ confirmationText }));
  const outcome = await executeDelete(started.payload.confirmationText);

  if (!outcome.ok) {
    const failedState = applyDeleteAllDataFailed(
      options.getState(),
      outcome.errorMessage,
    );
    options.setState(failedState);
    return {
      started: true,
      deleted: false,
      reloadFailed: false,
      blockedByInFlightMutations: false,
      nextState: failedState,
    };
  }

  // Clear every learner-owned in-memory slice immediately upon server confirmation,
  // before attempting to reload the empty learner list.
  options.resetAllLocalState();

  const succeededState = applyDeleteAllDataSucceeded(
    options.getState(),
    outcome.data,
  );
  options.setState(succeededState);

  let reloadResult: ReloadAfterDeleteResult;
  try {
    reloadResult = await options.reloadLearners();
  } catch (error) {
    reloadResult = {
      ok: false,
      errorMessage:
        error instanceof Error
          ? error.message
          : "Network error while refreshing learner view.",
    };
  }

  if (!reloadResult.ok) {
    const reloadFailedState = applyDeleteAllDataReloadFailed(
      options.getState(),
      reloadResult.errorMessage,
    );
    options.setState(reloadFailedState);
    return {
      started: true,
      deleted: true,
      reloadFailed: true,
      blockedByInFlightMutations: false,
      nextState: reloadFailedState,
    };
  }

  return {
    started: true,
    deleted: true,
    reloadFailed: false,
    blockedByInFlightMutations: false,
    nextState: options.getState(),
  };
}
