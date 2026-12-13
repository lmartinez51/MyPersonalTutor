import "./style.css";
import type {
  ApiErrorResponse,
  HealthResponse,
  LearnerLevel,
  LearnerProfile,
  PracticeSession,
  RealtimeClientSecretResponse,
  RealtimeModel,
  SupportedCorrectionMode,
} from "@mypersonaltutor/shared";
import {
  VoiceTutorClient,
  type MicPermissionState,
  type VoiceConnectionState,
} from "./realtime-client";
import { TranscriptPanelController } from "./transcript-panel";

const DEFAULT_NEW_TARGET_LANGUAGE = "English";
const DEFAULT_NEW_SUPPORT_LANGUAGE = "Spanish";

const statusDot = document.querySelector<HTMLSpanElement>("#statusDot")!;
const apiStatus = document.querySelector<HTMLSpanElement>("#apiStatus")!;
const learnerSelect = document.querySelector<HTMLSelectElement>("#learnerSelect")!;
const learnerForm = document.querySelector<HTMLFormElement>("#learnerForm")!;
const displayNameInput = document.querySelector<HTMLInputElement>("#displayName")!;
const targetLanguageInput = document.querySelector<HTMLInputElement>("#targetLanguage")!;
const supportLanguageInput = document.querySelector<HTMLInputElement>("#supportLanguage")!;
const cefrLevelSelect = document.querySelector<HTMLSelectElement>("#cefrLevel")!;
const correctionModeSelect = document.querySelector<HTMLSelectElement>("#correctionMode")!;
const langIndicator = document.querySelector<HTMLSpanElement>("#langIndicator")!;
const micStateEl = document.querySelector<HTMLSpanElement>("#micState")!;
const connStateEl = document.querySelector<HTMLSpanElement>("#connState")!;
const scenarioSelect = document.querySelector<HTMLSelectElement>("#scenarioSelect")!;
const modelSelect = document.querySelector<HTMLSelectElement>("#modelSelect")!;
const startBtn = document.querySelector<HTMLButtonElement>("#startBtn")!;
const interruptBtn = document.querySelector<HTMLButtonElement>("#interruptBtn")!;
const stopBtn = document.querySelector<HTMLButtonElement>("#stopBtn")!;
const errorBanner = document.querySelector<HTMLParagraphElement>("#errorBanner")!;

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
let activePracticeSessionId: string | null = null;

function showError(message: string | null): void {
  if (!message) {
    errorBanner.hidden = true;
    errorBanner.textContent = "";
    return;
  }
  errorBanner.hidden = false;
  errorBanner.textContent = message;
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
  const target = targetLanguageInput.value.trim() || "—";
  const support = supportLanguageInput.value.trim() || "—";
  langIndicator.textContent = `Target: ${target} · Support: ${support}`;
}

function setConnectionState(state: VoiceConnectionState): void {
  connStateEl.textContent = `State: ${state}`;
  const isActive =
    state === "connected" ||
    state === "listening" ||
    state === "tutor_speaking" ||
    state === "reconnecting";
  const isBusy =
    state === "requesting_credentials" || state === "connecting" || isActive;

  startBtn.disabled = isBusy;
  stopBtn.disabled = !isBusy;
  interruptBtn.disabled = state !== "tutor_speaking";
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

function applyLearnerToForm(learner: LearnerProfile | null): void {
  activeLearnerId = learner?.id ?? null;
  displayNameInput.value = learner?.displayName ?? "";
  targetLanguageInput.value =
    learner?.targetLanguage ?? DEFAULT_NEW_TARGET_LANGUAGE;
  supportLanguageInput.value =
    learner?.supportLanguage ?? DEFAULT_NEW_SUPPORT_LANGUAGE;
  cefrLevelSelect.value = learner?.cefrLevel ?? "";
  correctionModeSelect.value =
    learner?.correctionMode ?? "important-mistakes-only";
  updateLanguageIndicator();
}

async function loadLearners(selectId?: string): Promise<void> {
  const response = await fetch("/api/learners");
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
    option.textContent = `${learner.displayName} (${learner.targetLanguage}, ${learner.cefrLevel})`;
    learnerSelect.appendChild(option);
  }

  const targetId = selectId ?? learners[0]?.id ?? "";
  learnerSelect.value = targetId;
  applyLearnerToForm(learners.find((item) => item.id === targetId) ?? null);
}

learnerSelect.addEventListener("change", () => {
  showError(null);
  const selected = learners.find((item) => item.id === learnerSelect.value) ?? null;
  applyLearnerToForm(selected);
});

learnerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  showError(null);

  const selectedLevel = cefrLevelSelect.value.trim();
  if (!selectedLevel) {
    showError("Please select a CEFR level before saving the learner profile.");
    cefrLevelSelect.focus();
    return;
  }

  const payload = {
    displayName: displayNameInput.value.trim(),
    targetLanguage: targetLanguageInput.value.trim(),
    supportLanguage: supportLanguageInput.value.trim(),
    cefrLevel: selectedLevel as LearnerLevel,
    correctionMode: correctionModeSelect.value as SupportedCorrectionMode,
  };

  const isUpdate = activeLearnerId !== null;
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

  const saved = (await response.json()) as { data: LearnerProfile };
  await loadLearners(saved.data.id);
});

startBtn.addEventListener("click", async () => {
  showError(null);

  if (!activeLearnerId) {
    showError("Save or select a learner profile before starting a conversation.");
    return;
  }
  if (voiceClient.hasActiveSession) {
    return;
  }

  setConnectionState("requesting_credentials");
  const model = modelSelect.value as RealtimeModel;
  const scenario = scenarioSelect.value;

  const secretResponse = await fetch("/api/realtime/client-secret", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      learnerId: activeLearnerId,
      scenario,
      model,
    }),
  });

  if (!secretResponse.ok) {
    setConnectionState("error");
    showError(await readApiError(secretResponse));
    return;
  }

  const { data: provisioned } = (await secretResponse.json()) as {
    data: RealtimeClientSecretResponse;
  };

  userTranscriptPanel.reset("Listening…");
  tutorTranscriptPanel.reset("Waiting for tutor…");

  try {
    await voiceClient.connect(provisioned, model);
  } catch {
    return;
  }

  const sessionResponse = await fetch("/api/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      learnerId: activeLearnerId,
      topic: scenario,
      status: "active",
      targetLanguage: provisioned.session.targetLanguage,
      supportLanguage: provisioned.session.supportLanguage,
      cefrLevel: provisioned.session.cefrLevel,
      correctionMode: provisioned.session.correctionMode,
    }),
  });

  if (sessionResponse.ok) {
    const created = (await sessionResponse.json()) as { data: PracticeSession };
    activePracticeSessionId = created.data.id;
  }
});

interruptBtn.addEventListener("click", () => {
  voiceClient.interrupt();
});

stopBtn.addEventListener("click", () => {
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
