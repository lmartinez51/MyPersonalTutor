import "./style.css";
import type {
  ApiErrorResponse,
  HealthResponse,
  LearnerLevel,
  LearnerProfile,
  LearnerProfileWithPaths,
  LearningPath,
  PracticeSession,
  PracticeSessionSummary,
  RealtimeClientSecretResponse,
  RealtimeModel,
  SupportedCorrectionMode,
  SubmitVocabularyReviewResponse,
  VocabularyItem,
  VocabularyPartOfSpeech,
  VocabularyReviewQueueResponse,
  VocabularyReviewRating,
  VocabularyStatus,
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
import {
  applyReviewQueueLoaded,
  applyReviewQueueLoadFailed,
  beginReviewSubmission,
  completeReviewSubmissionSuccess,
  createInitialReviewSessionState,
  formatReviewDueButtonLabel,
  formatReviewScheduleSummary,
  getCurrentReviewCard,
  getReviewEmptyStateMessage,
  reconcileReviewSubmissionError,
  resetReviewStateForContext,
  revealReviewAnswer,
  type ReviewSessionState,
} from "./reviews";
import {
  formatPracticeSessionStatusLabel,
  PracticeSessionHeartbeatController,
} from "./session-lifecycle";
import {
  applySessionSummaryLoaded,
  applySessionSummaryLoadFailed,
  applySessionSummarySaved,
  applySessionSummarySaveFailed,
  beginSessionSummarySave,
  buildSessionSummaryContextKey,
  closeSessionSummaryEditor,
  createInitialSessionSummaryState,
  isSessionEligibleForReflection,
  openSessionSummaryEditor,
  resetSessionSummaryForContext,
  type SessionSummaryDraft,
  type SessionSummaryEditorState,
} from "./session-summary";
import {
  TranscriptPanelController,
  type TranscriptVocabularyCapture,
} from "./transcript-panel";
import {
  buildVocabularyCapturePrefill,
  buildVocabularyLabels,
  formatPartOfSpeechLabel,
  validateVocabularyFormDraft,
  type TranscriptProvenanceContext,
} from "./vocabulary";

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
const sessionReflectionForm = document.querySelector<HTMLFormElement>("#sessionReflectionForm")!;
const sessionReflectionLanguage = document.querySelector<HTMLSpanElement>("#sessionReflectionLanguage")!;
const sessionReflectionTopic = document.querySelector<HTMLParagraphElement>("#sessionReflectionTopic")!;
const sessionReflectionLoading = document.querySelector<HTMLParagraphElement>("#sessionReflectionLoading")!;
const sessionReflectionError = document.querySelector<HTMLParagraphElement>("#sessionReflectionError")!;
const sessionReflectionNotice = document.querySelector<HTMLParagraphElement>("#sessionReflectionNotice")!;
const reflectionSummaryInput = document.querySelector<HTMLTextAreaElement>("#reflectionSummary")!;
const reflectionStrengthsInput = document.querySelector<HTMLTextAreaElement>("#reflectionStrengths")!;
const reflectionCorrectionsInput = document.querySelector<HTMLTextAreaElement>("#reflectionCorrections")!;
const reflectionNextFocusInput = document.querySelector<HTMLTextAreaElement>("#reflectionNextFocus")!;
const saveReflectionBtn = document.querySelector<HTMLButtonElement>("#saveReflectionBtn")!;
const cancelReflectionBtn = document.querySelector<HTMLButtonElement>("#cancelReflectionBtn")!;

const vocabularySection = document.querySelector<HTMLElement>("#vocabularySection")!;
const vocabularyHeading = document.querySelector<HTMLHeadingElement>("#vocabularyHeading")!;
const vocabPathBadge = document.querySelector<HTMLSpanElement>("#vocabPathBadge")!;
const reviewDueBtn = document.querySelector<HTMLButtonElement>("#reviewDueBtn")!;
const addVocabBtn = document.querySelector<HTMLButtonElement>("#addVocabBtn")!;
const vocabManageView = document.querySelector<HTMLDivElement>("#vocabManageView")!;
const vocabReviewPanel = document.querySelector<HTMLElement>("#vocabReviewPanel")!;
const reviewPanelHeading = document.querySelector<HTMLHeadingElement>("#reviewPanelHeading")!;
const reviewDueSummary = document.querySelector<HTMLSpanElement>("#reviewDueSummary")!;
const closeReviewBtn = document.querySelector<HTMLButtonElement>("#closeReviewBtn")!;
const reviewErrorBanner = document.querySelector<HTMLParagraphElement>("#reviewErrorBanner")!;
const reviewStatusNotice = document.querySelector<HTMLParagraphElement>("#reviewStatusNotice")!;
const reviewEmptyState = document.querySelector<HTMLParagraphElement>("#reviewEmptyState")!;
const reviewCard = document.querySelector<HTMLElement>("#reviewCard")!;
const reviewCardTerm = document.querySelector<HTMLHeadingElement>("#reviewCardTerm")!;
const reviewCardPos = document.querySelector<HTMLSpanElement>("#reviewCardPos")!;
const reviewCardStateBadge = document.querySelector<HTMLParagraphElement>("#reviewCardStateBadge")!;
const reviewRevealActions = document.querySelector<HTMLDivElement>("#reviewRevealActions")!;
const reviewShowAnswerBtn = document.querySelector<HTMLButtonElement>("#reviewShowAnswerBtn")!;
const reviewCardAnswer = document.querySelector<HTMLDivElement>("#reviewCardAnswer")!;
const reviewCardMeaning = document.querySelector<HTMLParagraphElement>("#reviewCardMeaning")!;
const reviewCardExample = document.querySelector<HTMLParagraphElement>("#reviewCardExample")!;
const reviewCardTranslation = document.querySelector<HTMLParagraphElement>("#reviewCardTranslation")!;
const reviewCardNotes = document.querySelector<HTMLParagraphElement>("#reviewCardNotes")!;
const reviewRatingButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>(".review-rating-btn"),
);
const vocabActiveTabBtn = document.querySelector<HTMLButtonElement>("#vocabActiveTabBtn")!;
const vocabArchivedTabBtn = document.querySelector<HTMLButtonElement>("#vocabArchivedTabBtn")!;
const vocabSearchInput = document.querySelector<HTMLInputElement>("#vocabSearchInput")!;
const vocabErrorBanner = document.querySelector<HTMLParagraphElement>("#vocabErrorBanner")!;
const vocabStatusNotice = document.querySelector<HTMLParagraphElement>("#vocabStatusNotice")!;
const vocabForm = document.querySelector<HTMLFormElement>("#vocabForm")!;
const vocabFormTitle = document.querySelector<HTMLHeadingElement>("#vocabFormTitle")!;
const vocabProvenanceNotice = document.querySelector<HTMLSpanElement>("#vocabProvenanceNotice")!;
const vocabTermInput = document.querySelector<HTMLInputElement>("#vocabTerm")!;
const vocabPartOfSpeechSelect = document.querySelector<HTMLSelectElement>("#vocabPartOfSpeech")!;
const vocabMeaningLabel = document.querySelector<HTMLLabelElement>("#vocabMeaningLabel")!;
const vocabMeaningInput = document.querySelector<HTMLInputElement>("#vocabMeaning")!;
const vocabExampleLabel = document.querySelector<HTMLLabelElement>("#vocabExampleLabel")!;
const vocabExampleSentenceInput = document.querySelector<HTMLTextAreaElement>("#vocabExampleSentence")!;
const vocabExampleTranslationLabel = document.querySelector<HTMLLabelElement>("#vocabExampleTranslationLabel")!;
const vocabExampleTranslationInput = document.querySelector<HTMLTextAreaElement>("#vocabExampleTranslation")!;
const vocabNotesInput = document.querySelector<HTMLTextAreaElement>("#vocabNotes")!;
const vocabSubmitBtn = document.querySelector<HTMLButtonElement>("#vocabSubmitBtn")!;
const vocabCancelBtn = document.querySelector<HTMLButtonElement>("#vocabCancelBtn")!;
const vocabEmptyState = document.querySelector<HTMLParagraphElement>("#vocabEmptyState")!;
const vocabList = document.querySelector<HTMLUListElement>("#vocabList")!;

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
  onSaveToVocabulary: (capture) => {
    handleTutorTranscriptCapture(capture);
  },
});

let learners: LearnerProfile[] = [];
let activeLearnerId: string | null = null;
let learningPaths: LearningPath[] = [];
let activeLearningPathId: string | null = null;
let activePracticeSessionId: string | null = null;
const sessionHeartbeat = new PracticeSessionHeartbeatController({
  sendHeartbeat: async (sessionId) => {
    await fetch(`/api/sessions/${sessionId}/heartbeat`, {
      method: "POST",
    });
  },
});
let isVoiceBusy = false;
let activeVoiceAttempt = 0;

let vocabStatusView: VocabularyStatus = "active";
let vocabSearchQuery = "";
let vocabItems: VocabularyItem[] = [];
let vocabLoadRequestSeq = 0;
let vocabEditingItemId: string | null = null;
let vocabDraftSourceSessionId: string | null = null;
let vocabDraftFromTranscript = false;
let vocabPendingDeleteItemId: string | null = null;
let vocabSearchTimer: number | null = null;
let vocabContextKey: string | null = null;
let transcriptProvenance: TranscriptProvenanceContext | null = null;
let reviewState: ReviewSessionState = createInitialReviewSessionState();
let reviewQueueRequestSeq = 0;
let reflectionState: SessionSummaryEditorState =
  createInitialSessionSummaryState();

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
      syncReflectionContext();
      syncPathUi();
      void loadRecentSessionsForActivePath();
      void syncVocabularyContextAndReload();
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
  syncVocabularyHeaderAndAvailability();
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

function syncReflectionInputsFromDraft(draft: SessionSummaryDraft): void {
  reflectionSummaryInput.value = draft.summary;
  reflectionStrengthsInput.value = draft.strengths;
  reflectionCorrectionsInput.value = draft.corrections;
  reflectionNextFocusInput.value = draft.nextSessionFocus;
}

function readReflectionDraftFromInputs(): SessionSummaryDraft {
  return {
    summary: reflectionSummaryInput.value,
    strengths: reflectionStrengthsInput.value,
    corrections: reflectionCorrectionsInput.value,
    nextSessionFocus: reflectionNextFocusInput.value,
  };
}

function updateRecentSessionReflectionButtonHighlight(): void {
  const buttons = recentSessionsList.querySelectorAll<HTMLButtonElement>(
    ".recent-session-reflection-btn",
  );
  for (const button of buttons) {
    const isActive =
      reflectionState.isOpen &&
      reflectionState.session?.id === button.dataset.sessionId;
    button.classList.toggle("is-active", isActive);
    button.setAttribute("aria-expanded", String(isActive));
  }
}

function renderSessionReflectionEditor(syncInputs: boolean): void {
  if (reflectionState.notice) {
    sessionReflectionNotice.hidden = false;
    sessionReflectionNotice.textContent = reflectionState.notice;
  } else {
    sessionReflectionNotice.hidden = true;
    sessionReflectionNotice.textContent = "";
  }

  if (!reflectionState.isOpen || !reflectionState.session) {
    sessionReflectionForm.hidden = true;
    sessionReflectionLanguage.textContent = "";
    sessionReflectionTopic.textContent = "";
    sessionReflectionLoading.hidden = true;
    sessionReflectionError.hidden = true;
    sessionReflectionError.textContent = "";
    if (syncInputs) {
      syncReflectionInputsFromDraft(reflectionState.draft);
    }
    updateRecentSessionReflectionButtonHighlight();
    return;
  }

  sessionReflectionForm.hidden = false;
  sessionReflectionLanguage.textContent =
    reflectionState.session.targetLanguage;
  sessionReflectionTopic.textContent = `Session: ${reflectionState.session.topic}`;
  sessionReflectionLoading.hidden = !reflectionState.isLoading;

  if (reflectionState.error) {
    sessionReflectionError.hidden = false;
    sessionReflectionError.textContent = reflectionState.error;
  } else {
    sessionReflectionError.hidden = true;
    sessionReflectionError.textContent = "";
  }

  if (syncInputs) {
    syncReflectionInputsFromDraft(reflectionState.draft);
  }

  const inputsDisabled = reflectionState.isLoading || reflectionState.isSaving;
  reflectionSummaryInput.disabled = inputsDisabled;
  reflectionStrengthsInput.disabled = inputsDisabled;
  reflectionCorrectionsInput.disabled = inputsDisabled;
  reflectionNextFocusInput.disabled = inputsDisabled;
  saveReflectionBtn.disabled = inputsDisabled;
  saveReflectionBtn.textContent = reflectionState.isSaving
    ? "Saving…"
    : "Save Reflection";

  updateRecentSessionReflectionButtonHighlight();
}

function syncReflectionContext(): void {
  const nextContextKey = buildSessionSummaryContextKey(
    activeLearnerId,
    activeLearningPathId,
  );
  if (nextContextKey === reflectionState.contextKey) {
    return;
  }
  reflectionState = resetSessionSummaryForContext(
    reflectionState,
    nextContextKey,
  );
  renderSessionReflectionEditor(true);
}

async function handleOpenSessionReflection(
  session: PracticeSession,
): Promise<void> {
  const contextKey = buildSessionSummaryContextKey(
    activeLearnerId,
    activeLearningPathId,
  );
  const opened = openSessionSummaryEditor(reflectionState, session, contextKey);
  if (!opened.allowed) {
    return;
  }

  reflectionState = opened.nextState;
  renderSessionReflectionEditor(true);
  sessionReflectionForm.scrollIntoView({
    behavior: "smooth",
    block: "nearest",
  });

  try {
    const response = await fetch(opened.url, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      const errorMessage = await readApiError(response);
      const nextState = applySessionSummaryLoadFailed(
        reflectionState,
        errorMessage,
        opened.guard,
      );
      if (nextState !== reflectionState) {
        reflectionState = nextState;
        renderSessionReflectionEditor(false);
      }
      return;
    }

    const payload = (await response.json()) as {
      data: PracticeSessionSummary | null;
    };
    const nextState = applySessionSummaryLoaded(
      reflectionState,
      payload.data,
      opened.guard,
    );
    if (nextState !== reflectionState) {
      reflectionState = nextState;
      renderSessionReflectionEditor(true);
      reflectionSummaryInput.focus();
    }
  } catch (error) {
    const errorMessage =
      error instanceof Error
        ? error.message
        : "Failed to load saved reflection.";
    const nextState = applySessionSummaryLoadFailed(
      reflectionState,
      errorMessage,
      opened.guard,
    );
    if (nextState !== reflectionState) {
      reflectionState = nextState;
      renderSessionReflectionEditor(false);
    }
  }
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

    const mainEl = document.createElement("div");
    mainEl.className = "recent-session-main";

    const topicEl = document.createElement("span");
    topicEl.className = "recent-session-topic";
    topicEl.textContent = session.topic;

    const metaEl = document.createElement("span");
    metaEl.className = "recent-session-meta";
    metaEl.textContent = `${session.cefrLevel} · ${formatPracticeSessionStatusLabel(session)} · ${formatSessionTimestamp(session.startedAt)}`;

    mainEl.append(topicEl, metaEl);
    item.append(mainEl);

    if (isSessionEligibleForReflection(session)) {
      const reflectBtn = document.createElement("button");
      reflectBtn.type = "button";
      reflectBtn.className = "secondary recent-session-reflection-btn";
      reflectBtn.dataset.sessionId = session.id;
      const isActive =
        reflectionState.isOpen && reflectionState.session?.id === session.id;
      reflectBtn.classList.toggle("is-active", isActive);
      reflectBtn.setAttribute("aria-expanded", String(isActive));
      reflectBtn.textContent = "Add / Edit Reflection";
      reflectBtn.addEventListener("click", () => {
        void handleOpenSessionReflection(session);
      });
      item.append(reflectBtn);
    }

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
  if (
    activeLearnerId !== learnerId ||
    activeLearningPathId !== requestedPathId
  ) {
    return;
  }
  renderRecentSessions(activePath, payload.data);
}

function showVocabError(message: string | null): void {
  if (!message) {
    vocabErrorBanner.hidden = true;
    vocabErrorBanner.textContent = "";
    return;
  }
  vocabErrorBanner.hidden = false;
  vocabErrorBanner.textContent = message;
}

function showVocabNotice(message: string | null): void {
  if (!message) {
    vocabStatusNotice.hidden = true;
    vocabStatusNotice.textContent = "";
    return;
  }
  vocabStatusNotice.hidden = false;
  vocabStatusNotice.textContent = message;
}

function setVocabProvenanceNotice(message: string | null): void {
  if (!message) {
    vocabProvenanceNotice.hidden = true;
    vocabProvenanceNotice.textContent = "";
    return;
  }
  vocabProvenanceNotice.hidden = false;
  vocabProvenanceNotice.textContent = message;
}

function closeVocabForm(): void {
  vocabForm.hidden = true;
  vocabEditingItemId = null;
  vocabDraftSourceSessionId = null;
  vocabDraftFromTranscript = false;
  vocabTermInput.value = "";
  vocabPartOfSpeechSelect.value = "";
  vocabMeaningInput.value = "";
  vocabExampleSentenceInput.value = "";
  vocabExampleTranslationInput.value = "";
  vocabNotesInput.value = "";
  vocabFormTitle.textContent = "Add Vocabulary Entry";
  vocabSubmitBtn.textContent = "Save Vocabulary";
  setVocabProvenanceNotice(null);
}

function openVocabCreateForm(prefill?: {
  term?: string;
  exampleSentence?: string;
  sourceSessionId?: string | null;
  provenanceMessage?: string | null;
  fromTranscript?: boolean;
}): void {
  vocabEditingItemId = null;
  vocabDraftSourceSessionId = prefill?.sourceSessionId ?? null;
  vocabDraftFromTranscript = prefill?.fromTranscript ?? false;
  vocabFormTitle.textContent = "Add Vocabulary Entry";
  vocabSubmitBtn.textContent = "Save Vocabulary";
  vocabTermInput.value = prefill?.term ?? "";
  vocabPartOfSpeechSelect.value = "";
  vocabMeaningInput.value = "";
  vocabExampleSentenceInput.value = prefill?.exampleSentence ?? "";
  vocabExampleTranslationInput.value = "";
  vocabNotesInput.value = "";
  setVocabProvenanceNotice(prefill?.provenanceMessage ?? null);
  vocabForm.hidden = false;
}

function openVocabEditForm(item: VocabularyItem): void {
  showVocabError(null);
  showVocabNotice(null);
  vocabEditingItemId = item.id;
  vocabDraftSourceSessionId = null;
  vocabDraftFromTranscript = false;
  vocabPendingDeleteItemId = null;
  vocabFormTitle.textContent = `Edit Vocabulary Entry`;
  vocabSubmitBtn.textContent = "Save Changes";
  vocabTermInput.value = item.term;
  vocabPartOfSpeechSelect.value = item.partOfSpeech ?? "";
  vocabMeaningInput.value = item.meaning;
  vocabExampleSentenceInput.value = item.exampleSentence ?? "";
  vocabExampleTranslationInput.value = item.exampleTranslation ?? "";
  vocabNotesInput.value = item.notes ?? "";
  setVocabProvenanceNotice(
    item.sourceSessionId
      ? "Captured from a saved practice session."
      : null,
  );
  vocabForm.hidden = false;
  renderVocabularyList();
  vocabForm.scrollIntoView({ behavior: "smooth", block: "nearest" });
  vocabTermInput.focus();
}

function syncVocabularyHeaderAndAvailability(): void {
  const activeLearner = getActiveLearner();
  const activePath = getActiveLearningPath();
  const hasContext = Boolean(activeLearner && activePath);
  const supportLanguage =
    activeLearner?.supportLanguage ?? supportLanguageInput.value.trim();

  const labels = buildVocabularyLabels(
    activePath?.targetLanguage ?? null,
    supportLanguage,
  );
  vocabularyHeading.textContent = labels.heading;
  vocabMeaningLabel.textContent = labels.meaningLabel;
  vocabExampleLabel.textContent = labels.exampleLabel;
  vocabExampleTranslationLabel.textContent = labels.exampleTranslationLabel;

  if (activePath) {
    vocabPathBadge.hidden = false;
    vocabPathBadge.textContent = isInitialPathLanguage(activePath.targetLanguage)
      ? activePath.targetLanguage
      : `${activePath.targetLanguage} · Legacy`;
  } else {
    vocabPathBadge.hidden = true;
    vocabPathBadge.textContent = "";
  }

  reviewDueBtn.disabled = !hasContext;
  addVocabBtn.disabled = !hasContext;
  vocabActiveTabBtn.disabled = !hasContext;
  vocabArchivedTabBtn.disabled = !hasContext;
  vocabSearchInput.disabled = !hasContext;

  const isActiveView = vocabStatusView === "active";
  vocabActiveTabBtn.classList.toggle("is-active", isActiveView);
  vocabActiveTabBtn.setAttribute("aria-pressed", String(isActiveView));
  vocabArchivedTabBtn.classList.toggle("is-active", !isActiveView);
  vocabArchivedTabBtn.setAttribute("aria-pressed", String(!isActiveView));

  renderReviewPanel();
}

function renderReviewPanel(): void {
  const activePath = getActiveLearningPath();
  const hasContext = Boolean(activeLearnerId && activePath);

  reviewDueBtn.disabled = !hasContext;
  reviewDueBtn.textContent = formatReviewDueButtonLabel(reviewState.dueCount);
  reviewDueBtn.classList.toggle("is-active", reviewState.isOpen);
  reviewDueBtn.setAttribute("aria-pressed", String(reviewState.isOpen));

  vocabReviewPanel.hidden = !reviewState.isOpen;
  vocabManageView.hidden = reviewState.isOpen;

  if (!reviewState.isOpen) {
    return;
  }

  reviewPanelHeading.textContent = activePath
    ? `Review Due — ${activePath.targetLanguage}`
    : "Review Due Vocabulary";

  if (reviewState.isLoading) {
    reviewDueSummary.textContent = "Loading due queue…";
  } else if (reviewState.dueCount === null) {
    reviewDueSummary.textContent = reviewState.error ? "Refresh failed" : "";
  } else if (reviewState.dueCount === 0) {
    reviewDueSummary.textContent = "0 due";
  } else if (reviewState.dueCount === 1) {
    reviewDueSummary.textContent = "1 entry due";
  } else {
    reviewDueSummary.textContent = `${reviewState.dueCount} entries due`;
  }

  if (reviewState.error) {
    reviewErrorBanner.hidden = false;
    reviewErrorBanner.textContent = reviewState.error;
  } else {
    reviewErrorBanner.hidden = true;
    reviewErrorBanner.textContent = "";
  }

  if (reviewState.notice) {
    reviewStatusNotice.hidden = false;
    reviewStatusNotice.textContent = reviewState.notice;
  } else {
    reviewStatusNotice.hidden = true;
    reviewStatusNotice.textContent = "";
  }

  const current = getCurrentReviewCard(reviewState);
  if (!current) {
    reviewCard.hidden = true;
    reviewEmptyState.hidden = false;
    reviewEmptyState.textContent =
      getReviewEmptyStateMessage(reviewState, activePath?.targetLanguage ?? null) ??
      "Could not refresh the due review queue. Close and reopen Review Due to retry.";
    return;
  }

  reviewEmptyState.hidden = true;
  reviewCard.hidden = false;
  reviewCardTerm.textContent = current.item.term;

  if (current.item.partOfSpeech) {
    reviewCardPos.hidden = false;
    reviewCardPos.textContent = formatPartOfSpeechLabel(current.item.partOfSpeech);
  } else {
    reviewCardPos.hidden = true;
    reviewCardPos.textContent = "";
  }

  reviewCardStateBadge.textContent = `Card: ${current.reviewState.cardState} · Repetitions: ${current.reviewState.repetitions}`;

  if (!reviewState.answerRevealed) {
    reviewRevealActions.hidden = false;
    reviewShowAnswerBtn.disabled = reviewState.isLoading || reviewState.isSubmitting;
    reviewCardAnswer.hidden = true;
    for (const button of reviewRatingButtons) {
      button.disabled = true;
    }
    return;
  }

  reviewRevealActions.hidden = true;
  reviewCardAnswer.hidden = false;
  reviewCardMeaning.textContent = current.item.meaning;

  if (current.item.exampleSentence) {
    reviewCardExample.hidden = false;
    reviewCardExample.textContent = `Example: ${current.item.exampleSentence}`;
  } else {
    reviewCardExample.hidden = true;
    reviewCardExample.textContent = "";
  }

  if (current.item.exampleTranslation) {
    reviewCardTranslation.hidden = false;
    reviewCardTranslation.textContent = `Translation: ${current.item.exampleTranslation}`;
  } else {
    reviewCardTranslation.hidden = true;
    reviewCardTranslation.textContent = "";
  }

  if (current.item.notes) {
    reviewCardNotes.hidden = false;
    reviewCardNotes.textContent = `Notes: ${current.item.notes}`;
  } else {
    reviewCardNotes.hidden = true;
    reviewCardNotes.textContent = "";
  }

  const ratingsDisabled = reviewState.isLoading || reviewState.isSubmitting;
  for (const button of reviewRatingButtons) {
    button.disabled = ratingsDisabled;
  }
}

async function loadReviewQueueForActivePath(): Promise<void> {
  const requestSeq = ++reviewQueueRequestSeq;
  const learnerId = activeLearnerId;
  const activePath = getActiveLearningPath();

  if (!learnerId || !activePath) {
    reviewState = resetReviewStateForContext(null);
    renderReviewPanel();
    return;
  }

  const requestedPathId = activePath.id;
  const requestContextKey = `${learnerId}:${requestedPathId}`;
  if (reviewState.contextKey !== requestContextKey) {
    reviewState = resetReviewStateForContext(requestContextKey);
  }

  if (reviewState.isOpen) {
    reviewState = { ...reviewState, isLoading: true, error: null };
    renderReviewPanel();
  }

  try {
    const response = await fetch(
      `/api/learners/${learnerId}/paths/${requestedPathId}/review-queue?limit=20`,
      {
        headers: { Accept: "application/json" },
      },
    );

    if (
      requestSeq !== reviewQueueRequestSeq ||
      activeLearnerId !== learnerId ||
      activeLearningPathId !== requestedPathId
    ) {
      return;
    }

    if (!response.ok) {
      const errorMessage = await readApiError(response);
      if (
        requestSeq !== reviewQueueRequestSeq ||
        activeLearnerId !== learnerId ||
        activeLearningPathId !== requestedPathId
      ) {
        return;
      }
      reviewState = applyReviewQueueLoadFailed(
        reviewState,
        errorMessage,
        requestContextKey,
      );
      renderReviewPanel();
      return;
    }

    const payload = (await response.json()) as {
      data: VocabularyReviewQueueResponse;
    };
    if (
      requestSeq !== reviewQueueRequestSeq ||
      activeLearnerId !== learnerId ||
      activeLearningPathId !== requestedPathId
    ) {
      return;
    }

    reviewState = applyReviewQueueLoaded(
      reviewState,
      payload.data,
      requestContextKey,
    );
    renderReviewPanel();
  } catch (error) {
    if (
      requestSeq !== reviewQueueRequestSeq ||
      activeLearnerId !== learnerId ||
      activeLearningPathId !== requestedPathId
    ) {
      return;
    }
    reviewState = applyReviewQueueLoadFailed(
      reviewState,
      error instanceof Error
        ? error.message
        : "Failed to load due vocabulary for this learning path.",
      requestContextKey,
    );
    renderReviewPanel();
  }
}

async function submitReviewRating(
  rating: VocabularyReviewRating,
): Promise<void> {
  const learnerId = activeLearnerId;
  const activePath = getActiveLearningPath();
  const currentCard = getCurrentReviewCard(reviewState);
  if (!learnerId || !activePath || !currentCard) {
    return;
  }

  const transition = beginReviewSubmission(reviewState);
  if (!transition.allowed) {
    return;
  }

  const requestContextKey = `${learnerId}:${activePath.id}`;
  reviewQueueRequestSeq += 1;
  reviewState = transition.nextState;
  renderReviewPanel();

  try {
    const response = await fetch(
      `/api/learners/${learnerId}/paths/${activePath.id}/vocabulary/${currentCard.item.id}/reviews`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rating }),
      },
    );

    if (
      activeLearnerId !== learnerId ||
      activeLearningPathId !== activePath.id ||
      reviewState.contextKey !== requestContextKey
    ) {
      return;
    }

    if (!response.ok) {
      const errorMessage = await readApiError(response);
      if (
        activeLearnerId !== learnerId ||
        activeLearningPathId !== activePath.id ||
        reviewState.contextKey !== requestContextKey
      ) {
        return;
      }
      const reconciled = reconcileReviewSubmissionError(reviewState, {
        status: response.status,
        itemId: currentCard.item.id,
        itemTerm: currentCard.item.term,
        errorMessage,
        requestContextKey,
      });
      reviewState = reconciled.nextState;
      renderReviewPanel();
      if (reconciled.shouldRefreshQueue) {
        await loadReviewQueueForActivePath();
      }
      return;
    }

    const payload = (await response.json()) as {
      data: SubmitVocabularyReviewResponse;
    };
    if (
      activeLearnerId !== learnerId ||
      activeLearningPathId !== activePath.id ||
      reviewState.contextKey !== requestContextKey
    ) {
      return;
    }

    reviewState = completeReviewSubmissionSuccess(
      reviewState,
      currentCard.item.id,
      formatReviewScheduleSummary(
        currentCard.item.term,
        rating,
        payload.data.reviewState.intervalDays,
      ),
      requestContextKey,
    );
    renderReviewPanel();
    await loadReviewQueueForActivePath();
  } catch (error) {
    if (
      activeLearnerId !== learnerId ||
      activeLearningPathId !== activePath.id ||
      reviewState.contextKey !== requestContextKey
    ) {
      return;
    }
    const reconciled = reconcileReviewSubmissionError(reviewState, {
      status: null,
      itemId: currentCard.item.id,
      itemTerm: currentCard.item.term,
      errorMessage:
        error instanceof Error
          ? error.message
          : "Failed to record review rating.",
      requestContextKey,
    });
    reviewState = reconciled.nextState;
    renderReviewPanel();
  }
}

function renderVocabularyList(): void {
  const activePath = getActiveLearningPath();
  vocabList.replaceChildren();

  if (!activeLearnerId || !activePath) {
    vocabList.hidden = true;
    vocabEmptyState.hidden = false;
    vocabEmptyState.textContent =
      "Select a learner and learning path to view or add vocabulary.";
    return;
  }

  if (vocabItems.length === 0) {
    vocabList.hidden = true;
    vocabEmptyState.hidden = false;
    const trimmedSearch = vocabSearchQuery.trim();
    if (trimmedSearch.length > 0) {
      vocabEmptyState.textContent = `No ${vocabStatusView} vocabulary matches "${trimmedSearch}" for ${activePath.targetLanguage}.`;
    } else if (vocabStatusView === "archived") {
      vocabEmptyState.textContent = `No archived vocabulary entries for ${activePath.targetLanguage}.`;
    } else {
      vocabEmptyState.textContent = `No active vocabulary entries for ${activePath.targetLanguage} yet. Add one manually or save a phrase from a tutor message.`;
    }
    return;
  }

  vocabEmptyState.hidden = true;
  vocabList.hidden = false;

  for (const item of vocabItems) {
    const li = document.createElement("li");
    li.className = "vocab-item";
    li.dataset.vocabId = item.id;

    const topRow = document.createElement("div");
    topRow.className = "vocab-item-top";

    const titleGroup = document.createElement("div");
    titleGroup.className = "vocab-item-title";

    const termEl = document.createElement("h4");
    termEl.className = "vocab-item-term";
    termEl.textContent = item.term;
    titleGroup.appendChild(termEl);

    if (item.partOfSpeech) {
      const posEl = document.createElement("span");
      posEl.className = "vocab-pos-pill";
      posEl.textContent = formatPartOfSpeechLabel(item.partOfSpeech);
      titleGroup.appendChild(posEl);
    }

    topRow.appendChild(titleGroup);
    li.appendChild(topRow);

    const meaningEl = document.createElement("p");
    meaningEl.className = "vocab-item-meaning";
    meaningEl.textContent = item.meaning;
    li.appendChild(meaningEl);

    if (item.exampleSentence) {
      const exampleEl = document.createElement("p");
      exampleEl.className = "vocab-item-example";
      exampleEl.textContent = item.exampleSentence;
      li.appendChild(exampleEl);
    }

    if (item.exampleTranslation) {
      const translationEl = document.createElement("p");
      translationEl.className = "vocab-item-translation";
      translationEl.textContent = item.exampleTranslation;
      li.appendChild(translationEl);
    }

    if (item.notes) {
      const notesEl = document.createElement("p");
      notesEl.className = "vocab-item-notes";
      notesEl.textContent = `Notes: ${item.notes}`;
      li.appendChild(notesEl);
    }

    const actionsEl = document.createElement("div");
    actionsEl.className = "vocab-item-actions";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "secondary";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => {
      openVocabEditForm(item);
    });
    actionsEl.appendChild(editBtn);

    if (item.status === "active") {
      const archiveBtn = document.createElement("button");
      archiveBtn.type = "button";
      archiveBtn.className = "secondary";
      archiveBtn.textContent = "Archive";
      archiveBtn.addEventListener("click", () => {
        void updateVocabularyStatus(item, "archived");
      });
      actionsEl.appendChild(archiveBtn);
    } else {
      const restoreBtn = document.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.textContent = "Restore";
      restoreBtn.addEventListener("click", () => {
        void updateVocabularyStatus(item, "active");
      });
      actionsEl.appendChild(restoreBtn);

      if (vocabPendingDeleteItemId === item.id) {
        const confirmText = document.createElement("span");
        confirmText.className = "vocab-delete-confirm-text";
        confirmText.textContent = "Permanently delete this archived entry?";

        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.className = "danger";
        confirmBtn.textContent = "Confirm permanent delete";
        confirmBtn.addEventListener("click", () => {
          void deleteVocabularyItemPermanently(item);
        });

        const cancelDeleteBtn = document.createElement("button");
        cancelDeleteBtn.type = "button";
        cancelDeleteBtn.className = "secondary";
        cancelDeleteBtn.textContent = "Cancel";
        cancelDeleteBtn.addEventListener("click", () => {
          vocabPendingDeleteItemId = null;
          renderVocabularyList();
        });

        actionsEl.append(confirmText, confirmBtn, cancelDeleteBtn);
      } else {
        const deleteBtn = document.createElement("button");
        deleteBtn.type = "button";
        deleteBtn.className = "danger";
        deleteBtn.textContent = "Delete permanently";
        deleteBtn.addEventListener("click", () => {
          showVocabError(null);
          showVocabNotice(null);
          vocabPendingDeleteItemId = item.id;
          renderVocabularyList();
        });
        actionsEl.appendChild(deleteBtn);
      }
    }

    li.appendChild(actionsEl);
    vocabList.appendChild(li);
  }
}

async function loadVocabularyForActivePath(): Promise<void> {
  const requestSeq = ++vocabLoadRequestSeq;
  const learnerId = activeLearnerId;
  const activePath = getActiveLearningPath();

  if (!learnerId || !activePath) {
    vocabItems = [];
    vocabPendingDeleteItemId = null;
    renderVocabularyList();
    return;
  }

  const requestedPathId = activePath.id;
  const query = new URLSearchParams({ status: vocabStatusView });
  const trimmedSearch = vocabSearchQuery.trim();
  if (trimmedSearch.length > 0) {
    query.set("q", trimmedSearch);
  }

  try {
    const response = await fetch(
      `/api/learners/${learnerId}/paths/${requestedPathId}/vocabulary?${query.toString()}`,
      {
        headers: { Accept: "application/json" },
      },
    );

    if (
      requestSeq !== vocabLoadRequestSeq ||
      activeLearnerId !== learnerId ||
      activeLearningPathId !== requestedPathId
    ) {
      return;
    }

    if (!response.ok) {
      showVocabError(await readApiError(response));
      return;
    }

    const payload = (await response.json()) as { data: VocabularyItem[] };
    if (
      requestSeq !== vocabLoadRequestSeq ||
      activeLearnerId !== learnerId ||
      activeLearningPathId !== requestedPathId
    ) {
      return;
    }

    vocabItems = payload.data;
    if (
      vocabPendingDeleteItemId &&
      !vocabItems.some((item) => item.id === vocabPendingDeleteItemId)
    ) {
      vocabPendingDeleteItemId = null;
    }
    renderVocabularyList();
  } catch (error) {
    if (
      requestSeq !== vocabLoadRequestSeq ||
      activeLearnerId !== learnerId ||
      activeLearningPathId !== requestedPathId
    ) {
      return;
    }
    showVocabError(
      error instanceof Error
        ? error.message
        : "Failed to load vocabulary for this learning path.",
    );
  }
}

async function syncVocabularyContextAndReload(): Promise<void> {
  const nextContextKey =
    activeLearnerId && activeLearningPathId
      ? `${activeLearnerId}:${activeLearningPathId}`
      : null;

  const contextChanged = nextContextKey !== vocabContextKey;
  if (contextChanged) {
    vocabContextKey = nextContextKey;
    vocabItems = [];
    vocabPendingDeleteItemId = null;
    closeVocabForm();
    showVocabError(null);
    showVocabNotice(null);
    reviewQueueRequestSeq += 1;
    reviewState = resetReviewStateForContext(nextContextKey);
  }

  syncVocabularyHeaderAndAvailability();
  if (contextChanged) {
    renderVocabularyList();
  }
  await Promise.all([
    loadVocabularyForActivePath(),
    loadReviewQueueForActivePath(),
  ]);
}

async function updateVocabularyStatus(
  item: VocabularyItem,
  nextStatus: VocabularyStatus,
): Promise<void> {
  const learnerId = activeLearnerId;
  const pathId = activeLearningPathId;
  if (!learnerId || !pathId) {
    return;
  }

  showVocabError(null);
  showVocabNotice(null);
  vocabPendingDeleteItemId = null;

  try {
    const response = await fetch(
      `/api/learners/${learnerId}/paths/${pathId}/vocabulary/${item.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      },
    );

    if (activeLearnerId !== learnerId || activeLearningPathId !== pathId) {
      return;
    }

    if (!response.ok) {
      showVocabError(await readApiError(response));
      return;
    }

    if (vocabEditingItemId === item.id) {
      closeVocabForm();
    }

    showVocabNotice(
      nextStatus === "archived"
        ? `Archived "${item.term}". You can restore it anytime from Archived.`
        : `Restored "${item.term}" to Active vocabulary.`,
    );
    await Promise.all([
      loadVocabularyForActivePath(),
      loadReviewQueueForActivePath(),
    ]);
  } catch (error) {
    if (activeLearnerId !== learnerId || activeLearningPathId !== pathId) {
      return;
    }
    showVocabError(
      error instanceof Error
        ? error.message
        : "Failed to update vocabulary status.",
    );
  }
}

async function deleteVocabularyItemPermanently(
  item: VocabularyItem,
): Promise<void> {
  const learnerId = activeLearnerId;
  const pathId = activeLearningPathId;
  if (!learnerId || !pathId) {
    return;
  }

  showVocabError(null);
  showVocabNotice(null);

  try {
    const response = await fetch(
      `/api/learners/${learnerId}/paths/${pathId}/vocabulary/${item.id}`,
      {
        method: "DELETE",
      },
    );

    if (activeLearnerId !== learnerId || activeLearningPathId !== pathId) {
      return;
    }

    if (!response.ok) {
      showVocabError(await readApiError(response));
      return;
    }

    vocabPendingDeleteItemId = null;
    if (vocabEditingItemId === item.id) {
      closeVocabForm();
    }
    showVocabNotice(`Permanently deleted "${item.term}".`);
    await Promise.all([
      loadVocabularyForActivePath(),
      loadReviewQueueForActivePath(),
    ]);
  } catch (error) {
    if (activeLearnerId !== learnerId || activeLearningPathId !== pathId) {
      return;
    }
    showVocabError(
      error instanceof Error
        ? error.message
        : "Failed to permanently delete vocabulary entry.",
    );
  }
}

function handleTutorTranscriptCapture(
  capture: TranscriptVocabularyCapture,
): void {
  if (reviewState.isOpen) {
    reviewState = { ...reviewState, isOpen: false, answerRevealed: false };
    renderReviewPanel();
  }
  showVocabNotice(null);

  const result = buildVocabularyCapturePrefill({
    messageText: capture.messageText,
    selectedText: capture.selectedText,
    transcriptContext: transcriptProvenance,
    activeLearnerId,
    activeLearningPathId,
  });

  if (!result.ok) {
    showVocabError(result.reason);
    vocabularySection.scrollIntoView({ behavior: "smooth", block: "nearest" });
    return;
  }

  const provenanceMessage = result.prefill.sourceSessionId
    ? `Prefilled from tutor message (linked to current ${transcriptProvenance?.targetLanguage ?? ""} session).`
    : "Prefilled from tutor message (review and confirm before saving).";

  openVocabCreateForm({
    term: result.prefill.term,
    exampleSentence: result.prefill.exampleSentence,
    sourceSessionId: result.prefill.sourceSessionId,
    provenanceMessage,
    fromTranscript: true,
  });
  showVocabError(result.prefill.warning);

  vocabForm.scrollIntoView({ behavior: "smooth", block: "nearest" });
  if (result.prefill.term.length > 0) {
    vocabMeaningInput.focus();
  } else {
    vocabTermInput.focus();
  }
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
  sessionHeartbeat.stop();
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
    syncReflectionContext();
    syncPathUi();
    renderRecentSessions(null, []);
    await syncVocabularyContextAndReload();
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
  syncReflectionContext();
  syncPathUi();
  await Promise.all([
    loadRecentSessionsForActivePath(),
    syncVocabularyContextAndReload(),
  ]);
}

function applyLearnerToForm(learner: LearnerProfile | null): void {
  const previousLearnerId = activeLearnerId;
  activeLearnerId = learner?.id ?? null;
  displayNameInput.value = learner?.displayName ?? "";
  supportLanguageInput.value =
    learner?.supportLanguage ?? DEFAULT_NEW_SUPPORT_LANGUAGE;
  showPathNotice(null);

  if (!learner || previousLearnerId !== activeLearnerId) {
    learningPaths = [];
    activeLearningPathId = null;
    syncReflectionContext();
    syncPathUi();
    renderRecentSessions(null, []);
    void syncVocabularyContextAndReload();
    return;
  }

  updateLanguageIndicator();
  syncVocabularyHeaderAndAvailability();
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

  const startingPath = getActiveLearningPath();
  const startingLearnerName =
    getActiveLearner()?.displayName ?? displayNameInput.value.trim();
  const captured = captureVoiceSessionContext({
    learnerId: activeLearnerId,
    path: startingPath,
    scenario: scenarioSelect.value,
    model: modelSelect.value as RealtimeModel,
  });
  if (!captured.ok || !startingPath) {
    showError(captured.ok ? "Select a learning path first." : captured.reason);
    if (!captured.ok && captured.focusCefr) {
      cefrLevelSelect.focus();
    }
    return;
  }

  const sessionContext = captured.context;
  const sessionTargetLanguage = startingPath.targetLanguage;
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

  const sessionProvenance: TranscriptProvenanceContext = {
    learnerId: sessionContext.learnerId,
    learnerDisplayName: startingLearnerName,
    learningPathId: sessionContext.learningPathId,
    targetLanguage: sessionTargetLanguage,
    sessionId: null,
  };
  transcriptProvenance = sessionProvenance;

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
      if (transcriptProvenance === sessionProvenance) {
        sessionProvenance.sessionId = created.data.id;
        if (
          !vocabForm.hidden &&
          vocabEditingItemId === null &&
          vocabDraftFromTranscript &&
          vocabDraftSourceSessionId === null
        ) {
          vocabDraftSourceSessionId = created.data.id;
        }
      }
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
      sessionHeartbeat.start(created.data.id);
      await loadRecentSessionsForActivePath();
    }
  } catch {
    // Voice session is already connected; ignore non-fatal session-log network failures.
  }
});

reviewDueBtn.addEventListener("click", () => {
  if (!activeLearnerId || !activeLearningPathId) {
    return;
  }

  if (reviewState.isOpen) {
    reviewState = {
      ...reviewState,
      isOpen: false,
      answerRevealed: false,
      error: null,
      notice: null,
    };
    renderReviewPanel();
    return;
  }

  reviewState = {
    ...reviewState,
    isOpen: true,
    answerRevealed: false,
    error: null,
    notice: null,
    isLoading: true,
  };
  renderReviewPanel();
  void loadReviewQueueForActivePath();
});

closeReviewBtn.addEventListener("click", () => {
  reviewState = {
    ...reviewState,
    isOpen: false,
    answerRevealed: false,
    error: null,
    notice: null,
  };
  renderReviewPanel();
});

reviewShowAnswerBtn.addEventListener("click", () => {
  reviewState = revealReviewAnswer(reviewState);
  renderReviewPanel();
});

for (const button of reviewRatingButtons) {
  button.addEventListener("click", () => {
    const rating = button.dataset.reviewRating as
      | VocabularyReviewRating
      | undefined;
    if (!rating) {
      return;
    }
    void submitReviewRating(rating);
  });
}

addVocabBtn.addEventListener("click", () => {
  if (!activeLearnerId || !activeLearningPathId) {
    return;
  }
  if (reviewState.isOpen) {
    reviewState = { ...reviewState, isOpen: false, answerRevealed: false };
    renderReviewPanel();
  }
  showVocabError(null);
  showVocabNotice(null);
  vocabPendingDeleteItemId = null;
  openVocabCreateForm();
  renderVocabularyList();
  vocabTermInput.focus();
});

vocabCancelBtn.addEventListener("click", () => {
  closeVocabForm();
  showVocabError(null);
});

vocabActiveTabBtn.addEventListener("click", () => {
  if (vocabStatusView === "active") {
    return;
  }
  vocabStatusView = "active";
  vocabPendingDeleteItemId = null;
  showVocabError(null);
  syncVocabularyHeaderAndAvailability();
  void loadVocabularyForActivePath();
});

vocabArchivedTabBtn.addEventListener("click", () => {
  if (vocabStatusView === "archived") {
    return;
  }
  vocabStatusView = "archived";
  vocabPendingDeleteItemId = null;
  showVocabError(null);
  syncVocabularyHeaderAndAvailability();
  void loadVocabularyForActivePath();
});

vocabSearchInput.addEventListener("input", () => {
  vocabSearchQuery = vocabSearchInput.value;
  if (vocabSearchTimer !== null) {
    window.clearTimeout(vocabSearchTimer);
  }
  vocabSearchTimer = window.setTimeout(() => {
    vocabSearchTimer = null;
    void loadVocabularyForActivePath();
  }, 150);
});

vocabForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  showVocabError(null);
  showVocabNotice(null);

  const learnerId = activeLearnerId;
  const activePath = getActiveLearningPath();
  if (!learnerId || !activePath) {
    showVocabError("Select a learner and learning path first.");
    return;
  }

  const draft = {
    term: vocabTermInput.value,
    meaning: vocabMeaningInput.value,
    exampleSentence: vocabExampleSentenceInput.value,
    exampleTranslation: vocabExampleTranslationInput.value,
    notes: vocabNotesInput.value,
  };

  const validationError = validateVocabularyFormDraft(draft);
  if (validationError) {
    showVocabError(validationError);
    return;
  }

  const rawPos = vocabPartOfSpeechSelect.value.trim();
  const partOfSpeech: VocabularyPartOfSpeech | null =
    rawPos === "" ? null : (rawPos as VocabularyPartOfSpeech);
  const exampleSentence = draft.exampleSentence.trim() || null;
  const exampleTranslation = draft.exampleTranslation.trim() || null;
  const notes = draft.notes.trim() || null;

  const isEdit = vocabEditingItemId !== null;
  const url = isEdit
    ? `/api/learners/${learnerId}/paths/${activePath.id}/vocabulary/${vocabEditingItemId}`
    : `/api/learners/${learnerId}/paths/${activePath.id}/vocabulary`;
  const payload = isEdit
    ? {
        term: draft.term,
        meaning: draft.meaning,
        partOfSpeech,
        exampleSentence,
        exampleTranslation,
        notes,
      }
    : {
        term: draft.term,
        meaning: draft.meaning,
        partOfSpeech,
        exampleSentence,
        exampleTranslation,
        notes,
        sourceSessionId: vocabDraftSourceSessionId,
      };

  vocabSubmitBtn.disabled = true;
  try {
    const response = await fetch(url, {
      method: isEdit ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (activeLearnerId !== learnerId || activeLearningPathId !== activePath.id) {
      return;
    }

    if (!response.ok) {
      showVocabError(await readApiError(response));
      return;
    }

    const saved = (await response.json()) as { data: VocabularyItem };
    if (activeLearnerId !== learnerId || activeLearningPathId !== activePath.id) {
      return;
    }

    closeVocabForm();
    if (!isEdit && vocabStatusView !== "active") {
      vocabStatusView = "active";
      syncVocabularyHeaderAndAvailability();
    }
    showVocabNotice(
      isEdit
        ? `Updated "${saved.data.term}".`
        : `Saved "${saved.data.term}" to ${activePath.targetLanguage} vocabulary.`,
    );
    await Promise.all([
      loadVocabularyForActivePath(),
      loadReviewQueueForActivePath(),
    ]);
  } catch (error) {
    if (activeLearnerId !== learnerId || activeLearningPathId !== activePath.id) {
      return;
    }
    showVocabError(
      error instanceof Error
        ? error.message
        : "Failed to save vocabulary entry.",
    );
  } finally {
    vocabSubmitBtn.disabled = false;
  }
});

cancelReflectionBtn.addEventListener("click", () => {
  reflectionState = closeSessionSummaryEditor(reflectionState);
  renderSessionReflectionEditor(true);
});

sessionReflectionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const started = beginSessionSummarySave(
    reflectionState,
    readReflectionDraftFromInputs(),
  );
  reflectionState = started.nextState;
  renderSessionReflectionEditor(false);
  if (!started.allowed) {
    return;
  }

  try {
    const response = await fetch(started.url, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(started.payload),
    });

    if (!response.ok) {
      const errorMessage = await readApiError(response);
      const nextState = applySessionSummarySaveFailed(
        reflectionState,
        errorMessage,
        started.guard,
      );
      if (nextState !== reflectionState) {
        reflectionState = nextState;
        renderSessionReflectionEditor(false);
      }
      return;
    }

    const payload = (await response.json()) as {
      data: PracticeSessionSummary;
    };
    const nextState = applySessionSummarySaved(
      reflectionState,
      payload.data,
      started.guard,
    );
    if (nextState !== reflectionState) {
      reflectionState = nextState;
      renderSessionReflectionEditor(true);
    }
  } catch (error) {
    const errorMessage =
      error instanceof Error
        ? error.message
        : "Failed to save session reflection.";
    const nextState = applySessionSummarySaveFailed(
      reflectionState,
      errorMessage,
      started.guard,
    );
    if (nextState !== reflectionState) {
      reflectionState = nextState;
      renderSessionReflectionEditor(false);
    }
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
  sessionHeartbeat.stop();
  if (voiceClient.hasActiveSession) {
    voiceClient.disconnect();
  }
});

window.addEventListener("pagehide", () => {
  sessionHeartbeat.stop();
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
