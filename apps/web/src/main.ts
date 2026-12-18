import "./style.css";
import type {
  ApiErrorResponse,
  HealthResponse,
  LearnerLevel,
  LearnerProfile,
  LearnerProfileWithPaths,
  LearningPath,
  PracticeSession,
  RealtimeClientSecretResponse,
  RealtimeModel,
  SupportedCorrectionMode,
} from "@mypersonaltutor/shared";
import {
  captureVoiceSessionContext,
  formatActiveLanguageIndicator,
  formatLearningPathLabel,
  isInitialPathLanguage,
  pickActiveLearningPathId,
  replaceLearningPath,
} from "./learning-paths";
import {
  isVoiceContextLocked,
  VoiceTutorClient,
  type MicPermissionState,
  type VoiceConnectionState,
} from "./realtime-client";
import { TranscriptPanelController } from "./transcript-panel";

const DEFAULT_NEW_SUPPORT_LANGUAGE = "Spanish";
const MAX_RECENT_SESSIONS = 6;

const statusDot = document.querySelector<HTMLSpanElement>("#statusDot")!;
const apiStatus = document.querySelector<HTMLSpanElement>("#apiStatus")!;
const learnerSelect = document.querySelector<HTMLSelectElement>("#learnerSelect")!;
const learnerForm = document.querySelector<HTMLFormElement>("#learnerForm")!;
const displayNameInput = document.querySelector<HTMLInputElement>("#displayName")!;
const supportLanguageInput = document.querySelector<HTMLInputElement>("#supportLanguage")!;
const pathSettingsHint = document.querySelector<HTMLParagraphElement>("#pathSettingsHint")!;
const pathSettingsForm = document.querySelector<HTMLFormElement>("#pathSettingsForm")!;
const activePathBadge = document.querySelector<HTMLSpanElement>("#activePathBadge")!;
const pathTargetLanguageInput = document.querySelector<HTMLInputElement>("#pathTargetLanguage")!;
const cefrLevelSelect = document.querySelector<HTMLSelectElement>("#cefrLevel")!;
const correctionModeSelect = document.querySelector<HTMLSelectElement>("#correctionMode")!;
const pathStatusNotice = document.querySelector<HTMLParagraphElement>("#pathStatusNotice")!;
const learningPathSelector = document.querySelector<HTMLDivElement>("#learningPathSelector")!;
const langIndicator = document.querySelector<HTMLSpanElement>("#langIndicator")!;
const micStateEl = document.querySelector<HTMLSpanElement>("#micState")!;
const connStateEl = document.querySelector<HTMLSpanElement>("#connState")!;
const scenarioSelect = document.querySelector<HTMLSelectElement>("#scenarioSelect")!;
const modelSelect = document.querySelector<HTMLSelectElement>("#modelSelect")!;
const startBtn = document.querySelector<HTMLButtonElement>("#startBtn")!;
const interruptBtn = document.querySelector<HTMLButtonElement>("#interruptBtn")!;
const stopBtn = document.querySelector<HTMLButtonElement>("#stopBtn")!;
const errorBanner = document.querySelector<HTMLParagraphElement>("#errorBanner")!;
const recentSessionsHeading = document.querySelector<HTMLHeadingElement>("#recentSessionsHeading")!;
const recentSessionsEmpty = document.querySelector<HTMLParagraphElement>("#recentSessionsEmpty")!;
const recentSessionsList = document.querySelector<HTMLUListElement>("#recentSessionsList")!;

const userTranscriptPanel = new TranscriptPanelController({
  panelLabel: "your",
  scrollEl: document.querySelector<HTMLElement>("#userTranscriptViewport")!,
  listEl: document.querySelector<HTMLElement>("#userTranscriptList")!,
  emptyEl: document.querySelector<HTMLElement>("#userTranscriptEmpty")!,
  jumpBtn: document.querySelector<HTMLButtonElement>("#userJumpBtn")!,
});

const tutorTranscriptPanel = new TranscriptPanelController({
  panelLabel: "tutor",
  scrollEl: document.querySelector<HTMLElement>("#tutorTranscriptViewport")!,
  listEl: document.querySelector<HTMLElement>("#tutorTranscriptList")!,
  emptyEl: document.querySelector<HTMLElement>("#tutorTranscriptEmpty")!,
  jumpBtn: document.querySelector<HTMLButtonElement>("#tutorJumpBtn")!,
});

let learners: LearnerProfile[] = [];
let activeLearnerId: string | null = null;
let learningPaths: LearningPath[] = [];
let activeLearningPathId: string | null = null;
let activePracticeSessionId: string | null = null;
let isVoiceBusy = false;
let activeVoiceAttempt = 0;

function getActiveLearner(): LearnerProfile | null {
  return learners.find((item) => item.id === activeLearnerId) ?? null;
}

function getActiveLearningPath(): LearningPath | null {
  return learningPaths.find((path) => path.id === activeLearningPathId) ?? null;
}

function showError(message: string | null): void {
  if (!message) {
    errorBanner.hidden = true;
    errorBanner.textContent = "";
    return;
  }
  errorBanner.hidden = false;
  errorBanner.textContent = message;
}

function showPathNotice(message: string | null): void {
  if (!message) {
    pathStatusNotice.hidden = true;
    pathStatusNotice.textContent = "";
    return;
  }
  pathStatusNotice.hidden = false;
  pathStatusNotice.textContent = message;
}

async function readApiError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as ApiErrorResponse;
    if (body?.error?.message) {
      return body.error.message;
    }
  } catch {
    // Ignore non-JSON error payloads.
  }
  return `API returned HTTP ${response.status}`;
}

function updateLanguageIndicator(): void {
  const activePath = getActiveLearningPath();
  const supportLanguage =
    getActiveLearner()?.supportLanguage ?? supportLanguageInput.value.trim();
  langIndicator.textContent = formatActiveLanguageIndicator(
    activePath,
    supportLanguage,
  );
}

function renderLearningPathSelector(): void {
  learningPathSelector.replaceChildren();

  if (!activeLearnerId || learningPaths.length === 0) {
    const helper = document.createElement("p");
    helper.className = "helper-text";
    helper.textContent =
      "Select or create a learner to choose English or Portuguese.";
    learningPathSelector.appendChild(helper);
    return;
  }

  for (const path of learningPaths) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "path-tab-btn";
    if (path.id === activeLearningPathId) {
      button.classList.add("is-active");
    }
    if (path.cefrLevel === null) {
      button.classList.add("is-unconfigured");
    }
    button.setAttribute("aria-pressed", String(path.id === activeLearningPathId));
    button.disabled = isVoiceBusy;
    button.textContent = formatLearningPathLabel(path);
    button.addEventListener("click", () => {
      if (isVoiceBusy || path.id === activeLearningPathId) {
        return;
      }
      showError(null);
      showPathNotice(null);
      activeLearningPathId = path.id;
      syncPathUi();
      void loadRecentSessionsForActivePath();
    });
    learningPathSelector.appendChild(button);
  }
}

function renderPathSettingsForm(): void {
  const activePath = getActiveLearningPath();

  if (!activeLearnerId || !activePath) {
    pathSettingsForm.hidden = true;
    pathSettingsHint.hidden = false;
    activePathBadge.hidden = true;
    activePathBadge.textContent = "";
    showPathNotice(null);
    return;
  }

  pathSettingsForm.hidden = false;
  pathSettingsHint.hidden = true;
  activePathBadge.hidden = false;
  activePathBadge.textContent = isInitialPathLanguage(activePath.targetLanguage)
    ? activePath.targetLanguage
    : `${activePath.targetLanguage} · Legacy`;

  pathTargetLanguageInput.value = activePath.targetLanguage;
  cefrLevelSelect.value = activePath.cefrLevel ?? "";
  correctionModeSelect.value = activePath.correctionMode;
  setContextControlsLocked(isVoiceBusy);
}

function syncPathUi(): void {
  renderLearningPathSelector();
  renderPathSettingsForm();
  updateLanguageIndicator();
}

function formatSessionTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }
  return parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function renderRecentSessions(
  path: LearningPath | null,
  sessions: readonly PracticeSession[],
): void {
  recentSessionsHeading.textContent = path
    ? `Recent Sessions — ${path.targetLanguage}`
    : "Recent Sessions (Selected Path)";

  recentSessionsList.replaceChildren();

  if (!path || sessions.length === 0) {
    recentSessionsList.hidden = true;
    recentSessionsEmpty.hidden = false;
    recentSessionsEmpty.textContent = path
      ? `No sessions recorded for ${path.targetLanguage} yet.`
      : "Select a learning path to view its recent sessions.";
    return;
  }

  recentSessionsEmpty.hidden = true;
  recentSessionsList.hidden = false;

  for (const session of sessions.slice(0, MAX_RECENT_SESSIONS)) {
    const item = document.createElement("li");
    item.className = "recent-session-item";

    const topicEl = document.createElement("span");
    topicEl.className = "recent-session-topic";
    topicEl.textContent = session.topic;

    const metaEl = document.createElement("span");
    metaEl.className = "recent-session-meta";
    metaEl.textContent = `${session.cefrLevel} · ${session.status} · ${formatSessionTimestamp(session.startedAt)}`;

    item.append(topicEl, metaEl);
    recentSessionsList.appendChild(item);
  }
}

async function loadRecentSessionsForActivePath(): Promise<void> {
  const learnerId = activeLearnerId;
  const activePath = getActiveLearningPath();
  if (!learnerId || !activePath) {
    renderRecentSessions(null, []);
    return;
  }

  const requestedPathId = activePath.id;
  const query = new URLSearchParams({
    learnerId,
    learningPathId: requestedPathId,
  });

  const response = await fetch(`/api/sessions?${query.toString()}`, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    return;
  }

  const payload = (await response.json()) as { data: PracticeSession[] };
  if (activeLearningPathId !== requestedPathId) {
    return;
  }
  renderRecentSessions(activePath, payload.data);
}

function setFormControlsDisabled(form: HTMLFormElement, disabled: boolean): void {
  const controls = form.querySelectorAll<
    HTMLInputElement | HTMLSelectElement | HTMLButtonElement | HTMLTextAreaElement
  >("input, select, button, textarea");
  for (const control of controls) {
    control.disabled = disabled;
  }
}

function setContextControlsLocked(locked: boolean): void {
  learnerSelect.disabled = locked;
  scenarioSelect.disabled = locked;
  modelSelect.disabled = locked;
  setFormControlsDisabled(learnerForm, locked);
  setFormControlsDisabled(pathSettingsForm, locked);

  const pathButtons =
    learningPathSelector.querySelectorAll<HTMLButtonElement>(".path-tab-btn");
  for (const button of pathButtons) {
    button.disabled = locked;
  }
}

function setConnectionState(state: VoiceConnectionState): void {
  connStateEl.textContent = `State: ${state}`;
  isVoiceBusy = isVoiceContextLocked(state);

  startBtn.disabled = isVoiceBusy;
  stopBtn.disabled = !isVoiceBusy;
  interruptBtn.disabled = state !== "tutor_speaking";
  setContextControlsLocked(isVoiceBusy);
}

function setMicState(state: MicPermissionState): void {
  micStateEl.textContent = `Mic: ${state}`;
}

async function patchPracticeSessionStatus(
  status: "completed" | "cancelled",
): Promise<void> {
  const sessionId = activePracticeSessionId;
  activePracticeSessionId = null;
  if (!sessionId) return;

  await fetch(`/api/sessions/${sessionId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  }).catch(() => undefined);

  await loadRecentSessionsForActivePath();
}

const voiceClient = new VoiceTutorClient({
  onStateChange: setConnectionState,
  onMicStateChange: setMicState,
  onTranscriptsChange: (userMessages, tutorMessages) => {
    userTranscriptPanel.update(userMessages, "Listening…");
    tutorTranscriptPanel.update(tutorMessages, "Waiting for tutor…");
  },
  onError: (message) => showError(message),
  onUnexpectedDisconnect: () => {
    void patchPracticeSessionStatus("cancelled");
  },
});

async function checkApiHealth(): Promise<void> {
  try {
    const response = await fetch("/api/health", {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`API returned HTTP ${response.status}`);
    const health = (await response.json()) as HealthResponse;
    if (health.status !== "ok") throw new Error("API health response was not OK");

    apiStatus.textContent = `Connected (${health.service} · v${health.version})`;
    statusDot.classList.add("online");
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown connection error";
    apiStatus.textContent = `API unreachable (${message})`;
    statusDot.classList.remove("online");
  }
}

async function loadPathsForLearner(
  learnerId: string,
  preferredPathId?: string | null,
): Promise<void> {
  const response = await fetch(`/api/learners/${learnerId}/paths`, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    showError(await readApiError(response));
    learningPaths = [];
    activeLearningPathId = null;
    syncPathUi();
    renderRecentSessions(null, []);
    return;
  }

  const payload = (await response.json()) as { data: LearningPath[] };
  if (activeLearnerId !== learnerId) {
    return;
  }

  learningPaths = payload.data;
  activeLearningPathId = pickActiveLearningPathId(
    learningPaths,
    preferredPathId,
  );
  syncPathUi();
  await loadRecentSessionsForActivePath();
}

function applyLearnerToForm(learner: LearnerProfile | null): void {
  activeLearnerId = learner?.id ?? null;
  displayNameInput.value = learner?.displayName ?? "";
  supportLanguageInput.value =
    learner?.supportLanguage ?? DEFAULT_NEW_SUPPORT_LANGUAGE;
  showPathNotice(null);

  if (!learner) {
    learningPaths = [];
    activeLearningPathId = null;
    syncPathUi();
    renderRecentSessions(null, []);
    return;
  }

  updateLanguageIndicator();
}

async function loadLearners(
  selectId?: string,
  preferredPathId?: string | null,
): Promise<void> {
  const response = await fetch("/api/learners", {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    showError(await readApiError(response));
    return;
  }
  const payload = (await response.json()) as { data: LearnerProfile[] };
  learners = payload.data;

  learnerSelect.replaceChildren();
  const createOption = document.createElement("option");
  createOption.value = "";
  createOption.textContent = "+ Create new learner";
  learnerSelect.appendChild(createOption);

  for (const learner of learners) {
    const option = document.createElement("option");
    option.value = learner.id;
    option.textContent = `${learner.displayName} (Support: ${learner.supportLanguage})`;
    learnerSelect.appendChild(option);
  }

  const targetId = selectId ?? learners[0]?.id ?? "";
  learnerSelect.value = targetId;
  const selectedLearner = learners.find((item) => item.id === targetId) ?? null;
  applyLearnerToForm(selectedLearner);

  if (selectedLearner) {
    await loadPathsForLearner(selectedLearner.id, preferredPathId);
  }
}

learnerSelect.addEventListener("change", () => {
  if (isVoiceBusy) {
    learnerSelect.value = activeLearnerId ?? "";
    return;
  }
  showError(null);
  const selected =
    learners.find((item) => item.id === learnerSelect.value) ?? null;
  applyLearnerToForm(selected);
  if (selected) {
    void loadPathsForLearner(selected.id);
  }
});

learnerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isVoiceBusy) {
    return;
  }
  showError(null);
  showPathNotice(null);

  const payload = {
    displayName: displayNameInput.value.trim(),
    supportLanguage: supportLanguageInput.value.trim(),
  };

  const isUpdate = activeLearnerId !== null;
  const preservedPathId = isUpdate ? activeLearningPathId : null;

  const response = await fetch(
    isUpdate ? `/api/learners/${activeLearnerId}` : "/api/learners",
    {
      method: isUpdate ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );

  if (!response.ok) {
    showError(await readApiError(response));
    return;
  }

  const saved = (await response.json()) as {
    data: LearnerProfile | LearnerProfileWithPaths;
  };
  await loadLearners(saved.data.id, preservedPathId);
});

pathSettingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isVoiceBusy) {
    return;
  }
  showError(null);
  showPathNotice(null);

  const learnerId = activeLearnerId;
  const activePath = getActiveLearningPath();
  if (!learnerId || !activePath) {
    showError("Select a learner and learning path first.");
    return;
  }

  const rawLevel = cefrLevelSelect.value.trim();
  const cefrLevel: LearnerLevel | null =
    rawLevel === "" ? null : (rawLevel as LearnerLevel);
  const correctionMode = correctionModeSelect.value as SupportedCorrectionMode;

  const response = await fetch(
    `/api/learners/${learnerId}/paths/${activePath.id}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cefrLevel,
        correctionMode,
      }),
    },
  );

  if (!response.ok) {
    showError(await readApiError(response));
    return;
  }

  const { data: updatedPath } = (await response.json()) as {
    data: LearningPath;
  };
  learningPaths = replaceLearningPath(learningPaths, updatedPath);
  syncPathUi();
  showPathNotice(
    updatedPath.cefrLevel
      ? `Saved ${updatedPath.targetLanguage} settings (${updatedPath.cefrLevel}).`
      : `Saved ${updatedPath.targetLanguage} settings. Choose a CEFR level before starting a session.`,
  );
});

startBtn.addEventListener("click", async () => {
  showError(null);

  if (voiceClient.hasActiveSession || isVoiceBusy) {
    return;
  }

  const captured = captureVoiceSessionContext({
    learnerId: activeLearnerId,
    path: getActiveLearningPath(),
    scenario: scenarioSelect.value,
    model: modelSelect.value as RealtimeModel,
  });
  if (!captured.ok) {
    showError(captured.reason);
    if (captured.focusCefr) {
      cefrLevelSelect.focus();
    }
    return;
  }

  const sessionContext = captured.context;
  const attemptId = ++activeVoiceAttempt;
  setConnectionState("requesting_credentials");

  let provisioned: RealtimeClientSecretResponse;
  try {
    const secretResponse = await fetch("/api/realtime/client-secret", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        learnerId: sessionContext.learnerId,
        learningPathId: sessionContext.learningPathId,
        scenario: sessionContext.scenario,
        model: sessionContext.model,
      }),
    });

    if (attemptId !== activeVoiceAttempt) {
      return;
    }

    if (!secretResponse.ok) {
      const errorMessage = await readApiError(secretResponse);
      if (attemptId !== activeVoiceAttempt) {
        return;
      }
      setConnectionState("error");
      showError(errorMessage);
      return;
    }

    const secretPayload = (await secretResponse.json()) as {
      data: RealtimeClientSecretResponse;
    };
    if (attemptId !== activeVoiceAttempt) {
      return;
    }
    provisioned = secretPayload.data;
  } catch (error) {
    if (attemptId !== activeVoiceAttempt) {
      return;
    }
    setConnectionState("error");
    showError(
      error instanceof Error
        ? error.message
        : "Failed to request Realtime session credentials.",
    );
    return;
  }

  if (attemptId !== activeVoiceAttempt || !isVoiceBusy) {
    return;
  }

  userTranscriptPanel.reset("Listening…");
  tutorTranscriptPanel.reset("Waiting for tutor…");

  try {
    await voiceClient.connect(provisioned, sessionContext.model);
  } catch {
    return;
  }

  if (attemptId !== activeVoiceAttempt || !voiceClient.hasActiveSession) {
    return;
  }

  try {
    const sessionResponse = await fetch("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        learnerId: sessionContext.learnerId,
        learningPathId: sessionContext.learningPathId,
        topic: sessionContext.scenario,
        status: "active",
      }),
    });

    if (sessionResponse.ok) {
      const created = (await sessionResponse.json()) as { data: PracticeSession };
      if (attemptId !== activeVoiceAttempt || !voiceClient.hasActiveSession) {
        await fetch(`/api/sessions/${created.data.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "completed" }),
        }).catch(() => undefined);
        await loadRecentSessionsForActivePath();
        return;
      }
      activePracticeSessionId = created.data.id;
      await loadRecentSessionsForActivePath();
    }
  } catch {
    // Voice session is already connected; ignore non-fatal session-log network failures.
  }
});

interruptBtn.addEventListener("click", () => {
  voiceClient.interrupt();
});

stopBtn.addEventListener("click", () => {
  activeVoiceAttempt += 1;
  voiceClient.disconnect();
  void patchPracticeSessionStatus("completed");
});

window.addEventListener("beforeunload", () => {
  if (voiceClient.hasActiveSession) {
    voiceClient.disconnect();
  }
});

if ("permissions" in navigator) {
  void navigator.permissions
    .query({ name: "microphone" as PermissionName })
    .then((result) => {
      setMicState(result.state as MicPermissionState);
      result.onchange = () => setMicState(result.state as MicPermissionState);
    })
    .catch(() => undefined);
}

void checkApiHealth();
void loadLearners();
