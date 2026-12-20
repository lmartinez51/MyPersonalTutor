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

export interface LocalDataControlsState {
  readonly isExporting: boolean;
  readonly exportNotice: string | null;
  readonly exportError: string | null;
  readonly deleteConfirmOpen: boolean;
  readonly deleteConfirmationInput: string;
  readonly isDeleting: boolean;
  readonly deleteError: string | null;
  readonly deleteNotice: string | null;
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

export function canTriggerDeleteAllData(
  state: LocalDataControlsState,
  isVoiceBusy: boolean,
): boolean {
  return !isVoiceBusy && !state.isDeleting;
}

export function canConfirmDeleteAllData(
  state: LocalDataControlsState,
  isVoiceBusy: boolean,
): boolean {
  return (
    state.deleteConfirmOpen &&
    !isVoiceBusy &&
    !state.isDeleting &&
    isDeleteAllDataConfirmationValid(state.deleteConfirmationInput)
  );
}

export function beginLocalDataExport(state: LocalDataControlsState): {
  allowed: boolean;
  nextState: LocalDataControlsState;
} {
  if (state.isExporting) {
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
  };
}

export function updateDeleteAllDataInput(
  state: LocalDataControlsState,
  value: string,
): LocalDataControlsState {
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
      nextState: LocalDataControlsState;
    }
  | {
      allowed: true;
      payload: DeleteAllLocalDataRequest;
      nextState: LocalDataControlsState;
    };

export function beginDeleteAllData(
  state: LocalDataControlsState,
  isVoiceBusy: boolean,
): BeginDeleteAllDataResult {
  if (!canConfirmDeleteAllData(state, isVoiceBusy)) {
    return { allowed: false, nextState: state };
  }
  return {
    allowed: true,
    payload: { confirmationText: DELETE_ALL_DATA_CONFIRMATION_TEXT },
    nextState: {
      ...state,
      isDeleting: true,
      deleteError: null,
      deleteNotice: null,
    },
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
    deleteNotice: formatDeleteAllDataSuccessMessage(response),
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
