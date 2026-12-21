import "./style.css";
import type {
  ApiErrorResponse,
  FinalizePracticeSessionResponse,
  HealthResponse,
  LearnerLevel,
  LearnerProfile,
  LearnerProfileWithPaths,
  LearningObservation,
  LearningObservationEvidence,
  LearningObservationKindFilter,
  LearningObservationStatus,
  LearningObservationStatusFilter,
  LearningPath,
  PracticeSession,
  PracticeSessionSummary,
  RealtimeClientSecretResponse,
  RealtimeModel,
  SessionTranscriptMessage,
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
  applyEvidenceLoaded,
  applyEvidenceLoadFailed,
  applyObservationSaved,
  applyObservationSaveFailed,
  applyObservationsListFailed,
  applyObservationsListLoaded,
  beginObservationSave,
  beginObservationsListLoad,
  buildObservationEvidenceUrl,
  buildObservationItemUrl,
  buildObservationsContextKey,
  buildObservationsListUrl,
  closeObservationEvidencePanel,
  closeObservationForm,
  createInitialObservationsState,
  formatObservationEvidenceCount,
  formatObservationHeading,
  formatObservationKindLabel,
  formatObservationStatusLabel,
  getAvailableObservationStatusActions,
  getObservationEmptyStateMessage,
  openEditObservationForm,
  openObservationEvidencePanel,
  resetObservationsForContext,
  type ObservationsUiState,
} from "./observations";
import {
  buildSessionFinalizeUrl,
  fetchSessionAnalysisJobStatus,
  FINALIZE_FAILED_MESSAGE,
  isRetryableFinalizationHttpStatus,
  LateSessionFinalizationBuffer,
  PENDING_FINALIZATION_DISCARD_MESSAGE,
  PendingFinalizationStartGuard,
  SessionAnalysisPoller,
  SessionFinalizationCoordinator,
  SessionTranscriptCapture,
  type SessionAnalysisDisplayStatus,
  type SessionFinalizationRequestOutcome,
} from "./session-analysis";
import {
  applyLocalDataExportFailed,
  applyLocalDataExportSucceeded,
  beginLocalDataExport,
  cancelDeleteAllDataConfirmation,
  canConfirmDeleteAllData,
  canStartLocalDataExport,
  canTriggerDeleteAllData,
  clearDeleteAllDataReloadError,
  clearDeleteBlockedByInFlightMutationsError,
  createInitialLocalDataControlsState,
  createLearnerDataMutationGuard,
  DataResetEpoch,
  DELETE_BLOCKED_BY_IN_FLIGHT_MUTATIONS_MESSAGE,
  executeConfirmedDeleteAllDataFlow,
  executeLocalDataExport,
  openDeleteAllDataConfirmation,
  updateDeleteAllDataInput,
  type LocalDataControlsState,
  type ReloadAfterDeleteResult,
} from "./local-data";
import {
  formatLearningFocusHeading,
  formatLearningFocusMetricsSummary,
  formatRecommendationKindLabel,
  getLearningFocusEmptyStateMessage,
  LearningIntelligenceController,
  renderLearningFocusRecommendationsList,
} from "./learning-intelligence";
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
import {
  FocusReturnManager,
  LiveStatusAnnouncer,
  scrollElementIntoViewSafely,
  VocabularyFormHostController,
} from "./accessibility";
import {
  LearningPathsLoadController,
  RecentSessionsLoadController,
  type LearningPathsLoadState,
  type RecentSessionsLoadState,
} from "./context-loader";
import {
  dispatchWorkspaceEscape,
  formatReviewCardStageLabel,
  formatVoiceConnectionLabel,
  formatVoiceMicAnnouncement,
  formatVoiceMicLabel,
  formatVoiceStatusAnnouncement,
  resolveRecommendationAction,
  shouldShowActiveSessionBanner,
  WORKSPACE_ESCAPE_SURFACE_OWNERS,
  WorkspaceNavigationController,
  type MobileTranscriptView,
  type RecommendationNavigationAction,
  type WorkspaceEscapeSurface,
  type WorkspaceId,
} from "./workspace-navigation";

const DEFAULT_NEW_SUPPORT_LANGUAGE = "Spanish";
const MAX_RECENT_SESSIONS = 6;

const srLiveStatus = document.querySelector<HTMLDivElement>("#srLiveStatus")!;
const statusDot = document.querySelector<HTMLSpanElement>("#statusDot")!;
const apiStatus = document.querySelector<HTMLSpanElement>("#apiStatus")!;
const navPracticeBtn = document.querySelector<HTMLButtonElement>("#navPracticeBtn")!;
const navProgressBtn = document.querySelector<HTMLButtonElement>("#navProgressBtn")!;
const navVocabularyBtn = document.querySelector<HTMLButtonElement>("#navVocabularyBtn")!;
const navVocabDueCount = document.querySelector<HTMLSpanElement>("#navVocabDueCount")!;
const navSettingsBtn = document.querySelector<HTMLButtonElement>("#navSettingsBtn")!;
const workspacePractice = document.querySelector<HTMLElement>("#workspacePractice")!;
const workspaceProgress = document.querySelector<HTMLElement>("#workspaceProgress")!;
const workspaceVocabulary = document.querySelector<HTMLElement>("#workspaceVocabulary")!;
const workspaceSettings = document.querySelector<HTMLElement>("#workspaceSettings")!;
const activeSessionBanner = document.querySelector<HTMLDivElement>("#activeSessionBanner")!;
const activeSessionBannerText = document.querySelector<HTMLSpanElement>("#activeSessionBannerText")!;
const returnToPracticeBtn = document.querySelector<HTMLButtonElement>("#returnToPracticeBtn")!;
const bannerStopBtn = document.querySelector<HTMLButtonElement>("#bannerStopBtn")!;
const onboardingBanner = document.querySelector<HTMLElement>("#onboardingBanner")!;
const onboardingSetupBtn = document.querySelector<HTMLButtonElement>("#onboardingSetupBtn")!;
const practicePathEditBtn = document.querySelector<HTMLButtonElement>("#practicePathEditBtn")!;
const practiceFocusStrip = document.querySelector<HTMLElement>("#practiceFocusStrip")!;
const practiceFocusKind = document.querySelector<HTMLSpanElement>("#practiceFocusKind")!;
const practiceFocusTitle = document.querySelector<HTMLParagraphElement>("#practiceFocusTitle")!;
const practiceFocusRationale = document.querySelector<HTMLParagraphElement>("#practiceFocusRationale")!;
const practiceFocusActionBtn = document.querySelector<HTMLButtonElement>("#practiceFocusActionBtn")!;
const practiceFocusViewAllBtn = document.querySelector<HTMLButtonElement>("#practiceFocusViewAllBtn")!;
const progressStartPracticeBtn = document.querySelector<HTMLButtonElement>("#progressStartPracticeBtn")!;
const pathsLoadLoading = document.querySelector<HTMLParagraphElement>("#pathsLoadLoading")!;
const pathsLoadErrorRow = document.querySelector<HTMLDivElement>("#pathsLoadErrorRow")!;
const pathsLoadErrorBanner = document.querySelector<HTMLParagraphElement>("#pathsLoadErrorBanner")!;
const retryLoadPathsBtn = document.querySelector<HTMLButtonElement>("#retryLoadPathsBtn")!;

const learnerSelect = document.querySelector<HTMLSelectElement>("#learnerSelect")!;
const learnerForm = document.querySelector<HTMLFormElement>("#learnerForm")!;
const displayNameInput = document.querySelector<HTMLInputElement>("#displayName")!;
const supportLanguageInput = document.querySelector<HTMLInputElement>("#supportLanguage")!;
const learnerStatusNotice = document.querySelector<HTMLParagraphElement>("#learnerStatusNotice")!;
const pathSettingsHint = document.querySelector<HTMLParagraphElement>("#pathSettingsHint")!;
const pathSettingsForm = document.querySelector<HTMLFormElement>("#pathSettingsForm")!;
const activePathBadge = document.querySelector<HTMLSpanElement>("#activePathBadge")!;
const pathTargetLanguageInput = document.querySelector<HTMLInputElement>("#pathTargetLanguage")!;
const cefrLevelSelect = document.querySelector<HTMLSelectElement>("#cefrLevel")!;
const correctionModeSelect = document.querySelector<HTMLSelectElement>("#correctionMode")!;
const pathUnsavedHint = document.querySelector<HTMLParagraphElement>("#pathUnsavedHint")!;
const pathStatusNotice = document.querySelector<HTMLParagraphElement>("#pathStatusNotice")!;
const learningPathSelector = document.querySelector<HTMLDivElement>("#learningPathSelector")!;
const langIndicator = document.querySelector<HTMLParagraphElement>("#langIndicator")!;
const micStateEl = document.querySelector<HTMLSpanElement>("#micState")!;
const connStateEl = document.querySelector<HTMLSpanElement>("#connState")!;
const scenarioSelect = document.querySelector<HTMLSelectElement>("#scenarioSelect")!;
const modelSelect = document.querySelector<HTMLSelectElement>("#modelSelect")!;
const startBtn = document.querySelector<HTMLButtonElement>("#startBtn")!;
const interruptBtn = document.querySelector<HTMLButtonElement>("#interruptBtn")!;
const stopBtn = document.querySelector<HTMLButtonElement>("#stopBtn")!;
const discardPendingFinalizationPrompt = document.querySelector<HTMLDivElement>(
  "#discardPendingFinalizationPrompt",
)!;
const discardPendingFinalizationMessage =
  document.querySelector<HTMLParagraphElement>(
    "#discardPendingFinalizationMessage",
  )!;
const confirmDiscardPendingSessionBtn =
  document.querySelector<HTMLButtonElement>(
    "#confirmDiscardPendingSessionBtn",
  )!;
const cancelDiscardPendingSessionBtn =
  document.querySelector<HTMLButtonElement>(
    "#cancelDiscardPendingSessionBtn",
  )!;
const errorBanner = document.querySelector<HTMLParagraphElement>("#errorBanner")!;
const sessionPersistenceWarning = document.querySelector<HTMLParagraphElement>("#sessionPersistenceWarning")!;
const practiceCaptureNotice = document.querySelector<HTMLParagraphElement>("#practiceCaptureNotice")!;
const transcriptsGrid = document.querySelector<HTMLDivElement>("#transcriptsGrid")!;
const transcriptViewBothBtn = document.querySelector<HTMLButtonElement>("#transcriptViewBothBtn")!;
const transcriptViewTutorBtn = document.querySelector<HTMLButtonElement>("#transcriptViewTutorBtn")!;
const transcriptViewUserBtn = document.querySelector<HTMLButtonElement>("#transcriptViewUserBtn")!;
const conversationStage = document.querySelector<HTMLDivElement>("#conversationStage")!;
const practiceVocabDrawer = document.querySelector<HTMLElement>("#practiceVocabDrawer")!;
const closePracticeVocabDrawerBtn = document.querySelector<HTMLButtonElement>("#closePracticeVocabDrawerBtn")!;
const practiceVocabDrawerSlot = document.querySelector<HTMLDivElement>("#practiceVocabDrawerSlot")!;
const recentSessionsHeading = document.querySelector<HTMLHeadingElement>("#recentSessionsHeading")!;
const progressAnalysisStatusHint = document.querySelector<HTMLSpanElement>("#progressAnalysisStatusHint")!;
const recentSessionsLoading = document.querySelector<HTMLParagraphElement>("#recentSessionsLoading")!;
const recentSessionsErrorRow = document.querySelector<HTMLDivElement>("#recentSessionsErrorRow")!;
const recentSessionsErrorBanner = document.querySelector<HTMLParagraphElement>("#recentSessionsErrorBanner")!;
const retryRecentSessionsBtn = document.querySelector<HTMLButtonElement>("#retryRecentSessionsBtn")!;
const sessionAnalysisStatus = document.querySelector<HTMLParagraphElement>("#sessionAnalysisStatus")!;
const retrySessionFinalizeBtn = document.querySelector<HTMLButtonElement>("#retrySessionFinalizeBtn")!;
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

const learningFocusHeading = document.querySelector<HTMLHeadingElement>("#learningFocusHeading")!;
const learningFocusPathBadge = document.querySelector<HTMLSpanElement>("#learningFocusPathBadge")!;
const learningFocusMetrics = document.querySelector<HTMLSpanElement>("#learningFocusMetrics")!;
const learningFocusErrorRow = document.querySelector<HTMLDivElement>("#learningFocusErrorRow")!;
const learningFocusErrorBanner = document.querySelector<HTMLParagraphElement>("#learningFocusErrorBanner")!;
const retryLearningFocusBtn = document.querySelector<HTMLButtonElement>("#retryLearningFocusBtn")!;
const learningFocusEmptyState = document.querySelector<HTMLParagraphElement>("#learningFocusEmptyState")!;
const learningFocusList = document.querySelector<HTMLUListElement>("#learningFocusList")!;

const observationsSection = document.querySelector<HTMLElement>("#observationsSection")!;
const observationsHeading = document.querySelector<HTMLHeadingElement>("#observationsHeading")!;
const observationsPathBadge = document.querySelector<HTMLSpanElement>("#observationsPathBadge")!;
const observationsStatusFilter = document.querySelector<HTMLSelectElement>("#observationsStatusFilter")!;
const observationsKindFilter = document.querySelector<HTMLSelectElement>("#observationsKindFilter")!;
const observationsSearchInput = document.querySelector<HTMLInputElement>("#observationsSearchInput")!;
const observationsErrorRow = document.querySelector<HTMLDivElement>("#observationsErrorRow")!;
const observationsErrorBanner = document.querySelector<HTMLParagraphElement>("#observationsErrorBanner")!;
const retryObservationsBtn = document.querySelector<HTMLButtonElement>("#retryObservationsBtn")!;
const observationsStatusNotice = document.querySelector<HTMLParagraphElement>("#observationsStatusNotice")!;
const observationForm = document.querySelector<HTMLFormElement>("#observationForm")!;
const observationFormTitle = document.querySelector<HTMLHeadingElement>("#observationFormTitle")!;
const observationEditKindBadge = document.querySelector<HTMLSpanElement>("#observationEditKindBadge")!;
const observationFormError = document.querySelector<HTMLParagraphElement>("#observationFormError")!;
const observationTitleInput = document.querySelector<HTMLInputElement>("#observationTitleInput")!;
const observationDescriptionInput = document.querySelector<HTMLTextAreaElement>("#observationDescriptionInput")!;
const observationSubmitBtn = document.querySelector<HTMLButtonElement>("#observationSubmitBtn")!;
const observationCancelBtn = document.querySelector<HTMLButtonElement>("#observationCancelBtn")!;
const observationsEmptyState = document.querySelector<HTMLParagraphElement>("#observationsEmptyState")!;
const observationsList = document.querySelector<HTMLUListElement>("#observationsList")!;
const observationEvidencePanel = document.querySelector<HTMLElement>("#observationEvidencePanel")!;
const observationEvidenceTarget = document.querySelector<HTMLSpanElement>("#observationEvidenceTarget")!;
const closeObservationEvidenceBtn = document.querySelector<HTMLButtonElement>("#closeObservationEvidenceBtn")!;
const observationEvidenceError = document.querySelector<HTMLParagraphElement>("#observationEvidenceError")!;
const observationEvidenceLoading = document.querySelector<HTMLParagraphElement>("#observationEvidenceLoading")!;
const observationEvidenceEmpty = document.querySelector<HTMLParagraphElement>("#observationEvidenceEmpty")!;
const observationEvidenceList = document.querySelector<HTMLUListElement>("#observationEvidenceList")!;

const vocabularySection = document.querySelector<HTMLElement>("#vocabularySection")!;
const vocabularyHeading = document.querySelector<HTMLHeadingElement>("#vocabularyHeading")!;
const vocabPathBadge = document.querySelector<HTMLSpanElement>("#vocabPathBadge")!;
const vocabReviewHeroText = document.querySelector<HTMLParagraphElement>("#vocabReviewHeroText")!;
const reviewDueBtn = document.querySelector<HTMLButtonElement>("#reviewDueBtn")!;
const addVocabBtn = document.querySelector<HTMLButtonElement>("#addVocabBtn")!;
const vocabManageView = document.querySelector<HTMLElement>("#vocabManageView")!;
const vocabReviewPanel = document.querySelector<HTMLElement>("#vocabReviewPanel")!;
const reviewPanelHeading = document.querySelector<HTMLHeadingElement>("#reviewPanelHeading")!;
const reviewDueSummary = document.querySelector<HTMLSpanElement>("#reviewDueSummary")!;
const reviewCardProgress = document.querySelector<HTMLSpanElement>("#reviewCardProgress")!;
const closeReviewBtn = document.querySelector<HTMLButtonElement>("#closeReviewBtn")!;
const reviewErrorRow = document.querySelector<HTMLDivElement>("#reviewErrorRow")!;
const reviewErrorBanner = document.querySelector<HTMLParagraphElement>("#reviewErrorBanner")!;
const retryReviewQueueBtn = document.querySelector<HTMLButtonElement>("#retryReviewQueueBtn")!;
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
const vocabErrorRow = document.querySelector<HTMLDivElement>("#vocabErrorRow")!;
const vocabErrorBanner = document.querySelector<HTMLParagraphElement>("#vocabErrorBanner")!;
const retryVocabBtn = document.querySelector<HTMLButtonElement>("#retryVocabBtn")!;
const vocabStatusNotice = document.querySelector<HTMLParagraphElement>("#vocabStatusNotice")!;
const vocabLoadingState = document.querySelector<HTMLParagraphElement>("#vocabLoadingState")!;
const vocabInlineFormSlot = document.querySelector<HTMLDivElement>("#vocabInlineFormSlot")!;
const vocabForm = document.querySelector<HTMLFormElement>("#vocabForm")!;
const vocabFormTitle = document.querySelector<HTMLHeadingElement>("#vocabFormTitle")!;
const vocabProvenanceNotice = document.querySelector<HTMLSpanElement>("#vocabProvenanceNotice")!;
const vocabFormError = document.querySelector<HTMLParagraphElement>("#vocabFormError")!;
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

const exportLocalDataBtn = document.querySelector<HTMLButtonElement>("#exportLocalDataBtn")!;
const localDataExportError = document.querySelector<HTMLParagraphElement>("#localDataExportError")!;
const localDataExportNotice = document.querySelector<HTMLParagraphElement>("#localDataExportNotice")!;
const openDeleteAllDataBtn = document.querySelector<HTMLButtonElement>("#openDeleteAllDataBtn")!;
const deleteAllDataConfirmPanel = document.querySelector<HTMLDivElement>("#deleteAllDataConfirmPanel")!;
const deleteAllDataConfirmInput = document.querySelector<HTMLInputElement>("#deleteAllDataConfirmInput")!;
const localDataDeletePendingHint = document.querySelector<HTMLParagraphElement>("#localDataDeletePendingHint")!;
const confirmDeleteAllDataBtn = document.querySelector<HTMLButtonElement>("#confirmDeleteAllDataBtn")!;
const cancelDeleteAllDataBtn = document.querySelector<HTMLButtonElement>("#cancelDeleteAllDataBtn")!;
const localDataDeleteError = document.querySelector<HTMLParagraphElement>("#localDataDeleteError")!;
const localDataDeleteNotice = document.querySelector<HTMLParagraphElement>("#localDataDeleteNotice")!;
const localDataDeleteReloadError = document.querySelector<HTMLParagraphElement>("#localDataDeleteReloadError")!;
const localDataDeleteReloadActions = document.querySelector<HTMLDivElement>("#localDataDeleteReloadActions")!;
const retryReloadAfterDeleteBtn = document.querySelector<HTMLButtonElement>("#retryReloadAfterDeleteBtn")!;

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
    await learnerDataMutationGuard.runAsync(
      "practice_session_heartbeat",
      async () => {
        await fetch(`/api/sessions/${sessionId}/heartbeat`, {
          method: "POST",
        });
      },
    );
  },
});
const sessionTranscriptCapture = new SessionTranscriptCapture();
const lateSessionFinalizer = new LateSessionFinalizationBuffer();
const sessionFinalizer = new SessionFinalizationCoordinator({
  finalizeRequest: async (sessionId, payload) => {
    const guarded = await learnerDataMutationGuard.runAsync(
      "session_finalization",
      async (): Promise<SessionFinalizationRequestOutcome> => {
        const response = await fetch(buildSessionFinalizeUrl(sessionId), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(payload),
        });
        if (!response.ok) {
          return {
            ok: false,
            retryable: isRetryableFinalizationHttpStatus(response.status),
          };
        }
        const body = (await response.json()) as {
          data?: FinalizePracticeSessionResponse;
        };
        if (!body?.data?.session || !body?.data?.analysis) {
          return { ok: false, retryable: true };
        }
        return { ok: true, data: body.data };
      },
    );
    if (!guarded.executed) {
      return { ok: false, retryable: false };
    }
    return guarded.value;
  },
});
const pendingFinalizationStartGuard = new PendingFinalizationStartGuard(
  sessionFinalizer,
);

const workspaceNav = new WorkspaceNavigationController("practice");
const liveAnnouncer = new LiveStatusAnnouncer(srLiveStatus);
const vocabFormHost = new VocabularyFormHostController(vocabForm, {
  vocabulary: vocabInlineFormSlot,
  practice_drawer: practiceVocabDrawerSlot,
});
const vocabDrawerFocusReturn = new FocusReturnManager();
const reflectionFocusReturn = new FocusReturnManager();
const observationFormFocusReturn = new FocusReturnManager();
const evidencePanelFocusReturn = new FocusReturnManager();
const reviewPanelFocusReturn = new FocusReturnManager();
const discardPromptFocusReturn = new FocusReturnManager();
const deleteDataFocusReturn = new FocusReturnManager();

let currentVoiceState: VoiceConnectionState = "idle";
let currentMicState: MicPermissionState = "unknown";
let practiceFocusCurrentAction: RecommendationNavigationAction | null = null;
let highlightedObservationId: string | null = null;
let isVocabLoading = false;
let vocabLoadError: string | null = null;
let lastVocabDeleteButtonFocusId: string | null = null;
let lastObservationDeleteButtonFocusId: string | null = null;

function renderActiveSessionBanner(): void {
  const showBanner = shouldShowActiveSessionBanner(
    workspaceNav.getActiveWorkspace(),
    isVoiceBusy,
  );
  activeSessionBanner.hidden = !showBanner;
  if (!showBanner) {
    return;
  }
  const activePath = getActiveLearningPath();
  const languageText = activePath ? `${activePath.targetLanguage} · ` : "";
  activeSessionBannerText.textContent = `Voice session live · ${languageText}${formatVoiceConnectionLabel(currentVoiceState)}`;
  bannerStopBtn.disabled = !isVoiceBusy;
}

function renderWorkspaceNavigationUi(): void {
  const { activeWorkspace, mobileTranscriptView } = workspaceNav.getState();

  const workspaceMap: Record<WorkspaceId, { section: HTMLElement; button: HTMLButtonElement }> = {
    practice: { section: workspacePractice, button: navPracticeBtn },
    progress: { section: workspaceProgress, button: navProgressBtn },
    vocabulary: { section: workspaceVocabulary, button: navVocabularyBtn },
    settings: { section: workspaceSettings, button: navSettingsBtn },
  };

  for (const [id, entry] of Object.entries(workspaceMap) as Array<
    [WorkspaceId, { section: HTMLElement; button: HTMLButtonElement }]
  >) {
    const isCurrent = id === activeWorkspace;
    entry.section.hidden = !isCurrent;
    entry.button.classList.toggle("is-current", isCurrent);
    if (isCurrent) {
      entry.button.setAttribute("aria-current", "page");
    } else {
      entry.button.removeAttribute("aria-current");
    }
  }

  transcriptsGrid.dataset.mobileView = mobileTranscriptView;
  const viewButtons: Array<[MobileTranscriptView, HTMLButtonElement]> = [
    ["both", transcriptViewBothBtn],
    ["tutor", transcriptViewTutorBtn],
    ["user", transcriptViewUserBtn],
  ];
  for (const [view, button] of viewButtons) {
    const active = view === mobileTranscriptView;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }

  renderActiveSessionBanner();
}

workspaceNav.subscribe(() => {
  renderWorkspaceNavigationUi();
});

function navigateToWorkspace(target: WorkspaceId): void {
  workspaceNav.navigate(target);
}

function updateOnboardingBanner(): void {
  const hasLearners = learners.length > 0 && activeLearnerId !== null;
  onboardingBanner.hidden = hasLearners;
}

function showPracticeCaptureNotice(message: string | null): void {
  if (!message) {
    practiceCaptureNotice.hidden = true;
    practiceCaptureNotice.textContent = "";
    return;
  }
  practiceCaptureNotice.hidden = false;
  practiceCaptureNotice.textContent = message;
}

function showSessionPersistenceWarning(message: string | null): void {
  if (!message) {
    sessionPersistenceWarning.hidden = true;
    sessionPersistenceWarning.textContent = "";
    return;
  }
  sessionPersistenceWarning.hidden = false;
  sessionPersistenceWarning.textContent = message;
}

function showLearnerNotice(message: string | null): void {
  if (!message) {
    learnerStatusNotice.hidden = true;
    learnerStatusNotice.textContent = "";
    return;
  }
  learnerStatusNotice.hidden = false;
  learnerStatusNotice.textContent = message;
}

function syncPathUnsavedHint(): void {
  const activePath = getActiveLearningPath();
  if (!activePath || pathSettingsForm.hidden) {
    pathUnsavedHint.hidden = true;
    return;
  }
  const hasChanges =
    cefrLevelSelect.value !== (activePath.cefrLevel ?? "") ||
    correctionModeSelect.value !== activePath.correctionMode;
  pathUnsavedHint.hidden = !hasChanges;
}

function renderPendingDiscardConfirmation(moveFocus = false): void {
  const showPrompt = pendingFinalizationStartGuard.isAwaitingConfirmation;
  discardPendingFinalizationPrompt.hidden = !showPrompt;
  discardPendingFinalizationMessage.textContent = showPrompt
    ? PENDING_FINALIZATION_DISCARD_MESSAGE
    : "";
  if (showPrompt && moveFocus) {
    cancelDiscardPendingSessionBtn.focus();
  }
}

function renderSessionAnalysisStatus(
  message: string | null,
  status: SessionAnalysisDisplayStatus | null,
): void {
  const showRetry =
    status === "finalization_failed" &&
    sessionFinalizer.getPendingRetry() !== null;
  retrySessionFinalizeBtn.hidden = !showRetry;
  if (!showRetry) {
    retrySessionFinalizeBtn.disabled = false;
    retrySessionFinalizeBtn.textContent = "Retry submission";
  } else {
    retrySessionFinalizeBtn.disabled =
      isRetryingSessionFinalization || learnerDataMutationGuard.isLocked();
  }

  if (!message) {
    sessionAnalysisStatus.hidden = true;
    sessionAnalysisStatus.textContent = "";
    sessionAnalysisStatus.classList.remove("error-banner");
    sessionAnalysisStatus.classList.add("status-notice");
    progressAnalysisStatusHint.hidden = true;
    progressAnalysisStatusHint.textContent = "";
    return;
  }

  const isErrorTone =
    status === "failed" || status === "finalization_failed";
  sessionAnalysisStatus.hidden = false;
  sessionAnalysisStatus.textContent = message;
  sessionAnalysisStatus.classList.toggle("error-banner", isErrorTone);
  sessionAnalysisStatus.classList.toggle("status-notice", !isErrorTone);
  progressAnalysisStatusHint.hidden = false;
  progressAnalysisStatusHint.textContent = message;
}

function syncPendingFinalizationStatusUi(): void {
  if (sessionFinalizer.getPendingRetry() !== null) {
    renderSessionAnalysisStatus(FINALIZE_FAILED_MESSAGE, "finalization_failed");
  } else {
    renderSessionAnalysisStatus(null, null);
  }
}

const sessionAnalysisPoller = new SessionAnalysisPoller({
  fetchJobStatus: (sessionId) => fetchSessionAnalysisJobStatus(sessionId),
  onStatusChange: (message, status) => {
    renderSessionAnalysisStatus(message, status);
    if (status === "completed") {
      liveAnnouncer.announce("Session analysis finished. Learning observations and focus updated.");
    } else if (status === "failed" || status === "finalization_failed") {
      liveAnnouncer.announce(message ?? "Session analysis encountered an issue.");
    }
  },
  onCompleted: async (completedContextKey) => {
    const currentContextKey = buildObservationsContextKey(
      activeLearnerId,
      activeLearningPathId,
    );
    if (currentContextKey !== completedContextKey) {
      return;
    }
    await Promise.all([
      loadObservationsForActivePath(),
      loadLearningIntelligenceForActivePath(),
    ]);
  },
});

const dataResetEpoch = new DataResetEpoch();
const learningIntelligenceController = new LearningIntelligenceController({
  dataResetEpoch,
  onStateChange: () => {
    renderLearningFocusSection();
  },
});
const learningPathsLoader = new LearningPathsLoadController({
  dataResetEpoch,
  onStateChange: (state) => {
    renderLearningPathsLoadState(state);
  },
});
const recentSessionsLoader = new RecentSessionsLoadController({
  dataResetEpoch,
  onStateChange: (state) => {
    renderRecentSessionsState(state);
  },
});
let learnersLoadRequestSeq = 0;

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
let observationsState: ObservationsUiState = createInitialObservationsState();
let observationsSearchTimer: number | null = null;
let localDataState: LocalDataControlsState =
  createInitialLocalDataControlsState();
let isVocabSubmitting = false;
let isRetryingSessionFinalization = false;
const learnerDataMutationGuard = createLearnerDataMutationGuard(
  () => localDataState,
  {
    onChange: () => {
      if (!learnerDataMutationGuard.hasInFlightMutations()) {
        localDataState =
          clearDeleteBlockedByInFlightMutationsError(localDataState);
      }
      renderLocalDataControls();
    },
  },
);

function syncVoiceStartControlsDisabled(): void {
  startBtn.disabled =
    isVoiceBusy || !learnerDataMutationGuard.canMutate("voice_session_start");
  confirmDiscardPendingSessionBtn.disabled =
    isVoiceBusy ||
    !learnerDataMutationGuard.canMutate("pending_finalization_discard");
}

function syncLearnerMutationLockUi(): void {
  const deletionLocked = learnerDataMutationGuard.isLocked();
  setContextControlsLocked(isVoiceBusy || deletionLocked);
  syncVoiceStartControlsDisabled();

  if (!retrySessionFinalizeBtn.hidden) {
    retrySessionFinalizeBtn.disabled =
      isRetryingSessionFinalization || deletionLocked;
  }

  if (reflectionState.isOpen && reflectionState.session) {
    const reflectionDisabled =
      reflectionState.isLoading || reflectionState.isSaving || deletionLocked;
    reflectionSummaryInput.disabled = reflectionDisabled;
    reflectionStrengthsInput.disabled = reflectionDisabled;
    reflectionCorrectionsInput.disabled = reflectionDisabled;
    reflectionNextFocusInput.disabled = reflectionDisabled;
    saveReflectionBtn.disabled = reflectionDisabled;
  }

  if (observationsState.editorOpen) {
    const observationFormDisabled =
      observationsState.isSavingObservation || deletionLocked;
    observationTitleInput.disabled = observationFormDisabled;
    observationDescriptionInput.disabled = observationFormDisabled;
    observationSubmitBtn.disabled = observationFormDisabled;
  }

  const observationMutationButtons =
    observationsList.querySelectorAll<HTMLButtonElement>(
      ".observation-mutation-btn",
    );
  for (const button of observationMutationButtons) {
    button.disabled = deletionLocked;
  }

  const hasVocabContext = Boolean(getActiveLearner() && getActiveLearningPath());
  addVocabBtn.disabled = !hasVocabContext || deletionLocked;
  vocabTermInput.disabled = deletionLocked;
  vocabPartOfSpeechSelect.disabled = deletionLocked;
  vocabMeaningInput.disabled = deletionLocked;
  vocabExampleSentenceInput.disabled = deletionLocked;
  vocabExampleTranslationInput.disabled = deletionLocked;
  vocabNotesInput.disabled = deletionLocked;
  vocabSubmitBtn.disabled = isVocabSubmitting || deletionLocked;

  const vocabMutationButtons = vocabList.querySelectorAll<HTMLButtonElement>(
    ".vocab-mutation-btn",
  );
  for (const button of vocabMutationButtons) {
    button.disabled = deletionLocked;
  }

  const transcriptCaptureButtons =
    document.querySelectorAll<HTMLButtonElement>(
      "#tutorTranscriptList .transcript-save-btn",
    );
  for (const button of transcriptCaptureButtons) {
    button.disabled = deletionLocked;
  }

  if (reviewState.isOpen) {
    const ratingsDisabled =
      !reviewState.answerRevealed ||
      reviewState.isLoading ||
      reviewState.isSubmitting ||
      deletionLocked;
    for (const button of reviewRatingButtons) {
      button.disabled = ratingsDisabled;
    }
  }
}

function renderLocalDataControls(): void {
  exportLocalDataBtn.disabled = !canStartLocalDataExport(localDataState);
  exportLocalDataBtn.textContent = localDataState.isExporting
    ? "Exporting…"
    : "Export My Data";

  if (localDataState.exportError) {
    localDataExportError.hidden = false;
    localDataExportError.textContent = localDataState.exportError;
  } else {
    localDataExportError.hidden = true;
    localDataExportError.textContent = "";
  }

  if (localDataState.exportNotice) {
    localDataExportNotice.hidden = false;
    localDataExportNotice.textContent = localDataState.exportNotice;
  } else {
    localDataExportNotice.hidden = true;
    localDataExportNotice.textContent = "";
  }

  const hasInFlightMutations = learnerDataMutationGuard.hasInFlightMutations();
  openDeleteAllDataBtn.disabled = !canTriggerDeleteAllData(
    localDataState,
    isVoiceBusy,
  );
  deleteAllDataConfirmPanel.hidden = !localDataState.deleteConfirmOpen;
  if (
    deleteAllDataConfirmInput.value !== localDataState.deleteConfirmationInput
  ) {
    deleteAllDataConfirmInput.value = localDataState.deleteConfirmationInput;
  }
  deleteAllDataConfirmInput.disabled =
    isVoiceBusy || localDataState.isDeleting || localDataState.isExporting;
  if (hasInFlightMutations && !localDataState.isDeleting) {
    localDataDeletePendingHint.hidden = false;
    localDataDeletePendingHint.textContent =
      DELETE_BLOCKED_BY_IN_FLIGHT_MUTATIONS_MESSAGE;
  } else {
    localDataDeletePendingHint.hidden = true;
    localDataDeletePendingHint.textContent = "";
  }
  confirmDeleteAllDataBtn.disabled = !canConfirmDeleteAllData(
    localDataState,
    isVoiceBusy,
    hasInFlightMutations,
  );
  confirmDeleteAllDataBtn.textContent = localDataState.isDeleting
    ? "Deleting…"
    : "Delete All Data";
  cancelDeleteAllDataBtn.disabled = localDataState.isDeleting;

  if (localDataState.deleteError) {
    localDataDeleteError.hidden = false;
    localDataDeleteError.textContent = localDataState.deleteError;
  } else {
    localDataDeleteError.hidden = true;
    localDataDeleteError.textContent = "";
  }

  if (localDataState.deleteNotice) {
    localDataDeleteNotice.hidden = false;
    localDataDeleteNotice.textContent = localDataState.deleteNotice;
  } else {
    localDataDeleteNotice.hidden = true;
    localDataDeleteNotice.textContent = "";
  }

  if (localDataState.reloadError) {
    localDataDeleteReloadError.hidden = false;
    localDataDeleteReloadError.textContent = localDataState.reloadError;
    localDataDeleteReloadActions.hidden = false;
  } else {
    localDataDeleteReloadError.hidden = true;
    localDataDeleteReloadError.textContent = "";
    localDataDeleteReloadActions.hidden = true;
  }

  syncLearnerMutationLockUi();
}

function triggerBrowserJsonDownload(filename: string, jsonText: string): void {
  const blob = new Blob([jsonText], {
    type: "application/json;charset=utf-8",
  });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 1000);
}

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

function renderLearningPathsLoadState(state: LearningPathsLoadState): void {
  pathsLoadLoading.hidden = !state.isLoading;
  if (state.error) {
    pathsLoadErrorRow.hidden = false;
    pathsLoadErrorBanner.textContent = state.error;
  } else {
    pathsLoadErrorRow.hidden = true;
    pathsLoadErrorBanner.textContent = "";
  }
  retryLoadPathsBtn.disabled =
    state.isLoading || !activeLearnerId || learnerDataMutationGuard.isLocked();
}

function renderLearningPathSelector(): void {
  learningPathSelector.replaceChildren();

  const pathsLoadState = learningPathsLoader.getState();
  if (!activeLearnerId) {
    const helper = document.createElement("p");
    helper.className = "helper-text";
    helper.textContent =
      "Select or create a learner to choose English or Portuguese.";
    learningPathSelector.appendChild(helper);
    return;
  }

  if (pathsLoadState.isLoading && learningPaths.length === 0) {
    return;
  }

  if (learningPaths.length === 0) {
    if (!pathsLoadState.error) {
      const helper = document.createElement("p");
      helper.className = "helper-text";
      helper.textContent = "No learning paths available for this learner.";
      learningPathSelector.appendChild(helper);
    }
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
    button.disabled = isVoiceBusy || learnerDataMutationGuard.isLocked();
    button.textContent = formatLearningPathLabel(path);
    button.addEventListener("click", () => {
      if (
        isVoiceBusy ||
        !learnerDataMutationGuard.canMutate("learner_context") ||
        path.id === activeLearningPathId
      ) {
        return;
      }
      showError(null);
      showPathNotice(null);
      showPracticeCaptureNotice(null);
      highlightedObservationId = null;
      activeLearningPathId = path.id;
      syncReflectionContext();
      syncPathUi();
      void loadRecentSessionsForActivePath();
      void syncLearningIntelligenceContextAndReload();
      void syncObservationsContextAndReload();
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
    pathUnsavedHint.hidden = true;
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
  syncPathUnsavedHint();
  setContextControlsLocked(isVoiceBusy || learnerDataMutationGuard.isLocked());
}

function syncPathUi(): void {
  renderLearningPathSelector();
  renderPathSettingsForm();
  updateLanguageIndicator();
  renderLearningFocusSection();
  syncObservationsHeaderAndAvailability();
  syncVocabularyHeaderAndAvailability();
  renderActiveSessionBanner();
  updateOnboardingBanner();
}

function handleRecommendationAction(
  action: RecommendationNavigationAction,
): void {
  if (action.kind === "open_vocabulary_review") {
    navigateToWorkspace("vocabulary");
    if (activeLearnerId && activeLearningPathId) {
      reviewPanelFocusReturn.remember(reviewDueBtn);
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
      scrollElementIntoViewSafely(vocabReviewPanel, "nearest");
    }
    return;
  }

  if (action.kind === "open_observation") {
    navigateToWorkspace("progress");
    highlightedObservationId = action.observationId;
    renderObservationsSection(false);
    const matchedCard = observationsList.querySelector<HTMLLIElement>(
      `li[data-observation-id="${action.observationId}"]`,
    );
    if (matchedCard) {
      scrollElementIntoViewSafely(matchedCard, "nearest");
      void handleOpenObservationEvidence(action.observationId);
    } else {
      scrollElementIntoViewSafely(observationsSection, "nearest");
      void handleOpenObservationEvidence(action.observationId);
    }
    return;
  }

  if (action.kind === "open_observations_section") {
    navigateToWorkspace("progress");
    scrollElementIntoViewSafely(observationsSection, "nearest");
    return;
  }

  // open_practice
  navigateToWorkspace("practice");
  if (!startBtn.disabled) {
    startBtn.focus();
  }
}

function renderPracticeFocusPreview(): void {
  const activePath = getActiveLearningPath();
  const state = learningIntelligenceController.getState();
  const topRecommendation = state.snapshot?.recommendations[0] ?? null;

  if (!activePath || !state.snapshot || !topRecommendation) {
    practiceFocusStrip.hidden = true;
    practiceFocusCurrentAction = null;
    practiceFocusKind.textContent = "";
    practiceFocusTitle.textContent = "";
    practiceFocusRationale.textContent = "";
    return;
  }

  const action = resolveRecommendationAction(
    topRecommendation,
    state.snapshot,
    "practice",
  );
  practiceFocusCurrentAction = action;
  practiceFocusKind.textContent = formatRecommendationKindLabel(
    topRecommendation.kind,
  );
  practiceFocusTitle.textContent = topRecommendation.title;
  practiceFocusRationale.textContent = topRecommendation.rationale;
  practiceFocusActionBtn.textContent = action.label;
  practiceFocusStrip.hidden = false;
}

function renderLearningFocusSection(): void {
  const activePath = getActiveLearningPath();
  const state = learningIntelligenceController.getState();

  learningFocusHeading.textContent = formatLearningFocusHeading(
    activePath?.targetLanguage,
  );
  if (activePath) {
    learningFocusPathBadge.hidden = false;
    learningFocusPathBadge.textContent = activePath.targetLanguage;
  } else {
    learningFocusPathBadge.hidden = true;
    learningFocusPathBadge.textContent = "";
  }

  const metricsSummary = formatLearningFocusMetricsSummary(state.snapshot);
  if (activePath && metricsSummary) {
    learningFocusMetrics.hidden = false;
    learningFocusMetrics.textContent = metricsSummary;
  } else {
    learningFocusMetrics.hidden = true;
    learningFocusMetrics.textContent = "";
  }

  if (state.error) {
    learningFocusErrorRow.hidden = false;
    learningFocusErrorBanner.hidden = false;
    learningFocusErrorBanner.textContent = state.error;
  } else {
    learningFocusErrorRow.hidden = true;
    learningFocusErrorBanner.hidden = true;
    learningFocusErrorBanner.textContent = "";
  }
  retryLearningFocusBtn.disabled = state.isLoading || !activePath;

  const recommendations = state.snapshot?.recommendations ?? [];
  if (!activePath || !state.snapshot || recommendations.length === 0) {
    learningFocusList.replaceChildren();
    learningFocusList.hidden = true;
    const emptyMessage = getLearningFocusEmptyStateMessage(
      state,
      activePath?.targetLanguage,
    );
    if (emptyMessage) {
      learningFocusEmptyState.hidden = false;
      learningFocusEmptyState.textContent = emptyMessage;
    } else {
      learningFocusEmptyState.hidden = true;
      learningFocusEmptyState.textContent = "";
    }
    renderPracticeFocusPreview();
    return;
  }

  learningFocusEmptyState.hidden = true;
  learningFocusEmptyState.textContent = "";
  learningFocusList.hidden = false;
  renderLearningFocusRecommendationsList(
    document,
    learningFocusList,
    state.snapshot,
    {
      surface: "progress",
      onAction: (action) => {
        handleRecommendationAction(action);
      },
    },
  );
  renderPracticeFocusPreview();
}

async function syncLearningIntelligenceContextAndReload(): Promise<void> {
  await learningIntelligenceController.syncAndLoad(
    activeLearnerId,
    activeLearningPathId,
  );
}

async function loadLearningIntelligenceForActivePath(): Promise<void> {
  await learningIntelligenceController.loadForContext(
    activeLearnerId,
    activeLearningPathId,
  );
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

  const inputsDisabled =
    reflectionState.isLoading ||
    reflectionState.isSaving ||
    learnerDataMutationGuard.isLocked();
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
  triggerElement?: HTMLElement | null,
): Promise<void> {
  const epoch = dataResetEpoch.current;
  const contextKey = buildSessionSummaryContextKey(
    activeLearnerId,
    activeLearningPathId,
  );
  const opened = openSessionSummaryEditor(reflectionState, session, contextKey);
  if (!opened.allowed) {
    return;
  }

  reflectionFocusReturn.remember(
    triggerElement ?? (document.activeElement as HTMLElement | null),
  );
  reflectionState = opened.nextState;
  renderSessionReflectionEditor(true);
  scrollElementIntoViewSafely(sessionReflectionForm, "nearest");

  try {
    const response = await fetch(opened.url, {
      headers: { Accept: "application/json" },
    });
    if (!dataResetEpoch.isCurrent(epoch)) {
      return;
    }
    if (!response.ok) {
      const errorMessage = await readApiError(response);
      if (!dataResetEpoch.isCurrent(epoch)) {
        return;
      }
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
    if (!dataResetEpoch.isCurrent(epoch)) {
      return;
    }
    const nextState = applySessionSummaryLoaded(
      reflectionState,
      payload.data,
      opened.guard,
    );
    if (nextState !== reflectionState) {
      reflectionState = nextState;
      renderSessionReflectionEditor(true);
      if (!learnerDataMutationGuard.isLocked()) {
        reflectionSummaryInput.focus();
      }
    }
  } catch (error) {
    if (!dataResetEpoch.isCurrent(epoch)) {
      return;
    }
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

function renderRecentSessionsState(state: RecentSessionsLoadState): void {
  const activePath = getActiveLearningPath();
  recentSessionsHeading.textContent = activePath
    ? `Session History — ${activePath.targetLanguage}`
    : "Session History";

  recentSessionsLoading.hidden = !state.isLoading;
  if (state.error) {
    recentSessionsErrorRow.hidden = false;
    recentSessionsErrorBanner.textContent = state.error;
  } else {
    recentSessionsErrorRow.hidden = true;
    recentSessionsErrorBanner.textContent = "";
  }
  retryRecentSessionsBtn.disabled = state.isLoading || !activePath;

  recentSessionsList.replaceChildren();

  if (!activePath || state.isLoading || state.error || state.sessions.length === 0) {
    recentSessionsList.hidden = true;
    if (state.isLoading || state.error) {
      recentSessionsEmpty.hidden = true;
      recentSessionsEmpty.textContent = "";
    } else {
      recentSessionsEmpty.hidden = false;
      recentSessionsEmpty.textContent = activePath
        ? `No sessions recorded for ${activePath.targetLanguage} yet.`
        : "Select a learning path to view its session history.";
    }
    return;
  }

  recentSessionsEmpty.hidden = true;
  recentSessionsList.hidden = false;

  for (const session of state.sessions.slice(0, MAX_RECENT_SESSIONS)) {
    const item = document.createElement("li");
    item.className = "recent-session-item";

    const mainEl = document.createElement("div");
    mainEl.className = "recent-session-main";

    const topicEl = document.createElement("span");
    topicEl.className = "recent-session-topic";
    topicEl.textContent = session.topic;

    const metaEl = document.createElement("span");
    metaEl.className = "recent-session-meta";
    metaEl.textContent = `${session.targetLanguage} · ${session.cefrLevel} · ${formatPracticeSessionStatusLabel(session)} · ${formatSessionTimestamp(session.startedAt)}`;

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
        void handleOpenSessionReflection(session, reflectBtn);
      });
      item.append(reflectBtn);
    }

    recentSessionsList.appendChild(item);
  }
}

async function loadRecentSessionsForActivePath(): Promise<void> {
  await recentSessionsLoader.loadForContext(
    activeLearnerId,
    activeLearningPathId,
  );
}

function syncObservationsHeaderAndAvailability(): void {
  const activePath = getActiveLearningPath();
  const hasContext = Boolean(activeLearnerId && activePath);

  observationsHeading.textContent = formatObservationHeading(
    activePath?.targetLanguage,
  );
  if (activePath) {
    observationsPathBadge.hidden = false;
    observationsPathBadge.textContent = activePath.targetLanguage;
  } else {
    observationsPathBadge.hidden = true;
    observationsPathBadge.textContent = "";
  }

  observationsStatusFilter.disabled = !hasContext;
  observationsKindFilter.disabled = !hasContext;
  observationsSearchInput.disabled = !hasContext;
}

function syncObservationFormInputsFromState(): void {
  observationTitleInput.value = observationsState.editorDraft.title;
  observationDescriptionInput.value = observationsState.editorDraft.description;
}

function renderObservationForm(syncInputs: boolean): void {
  if (!observationsState.editorOpen) {
    observationForm.hidden = true;
    observationFormError.hidden = true;
    observationFormError.textContent = "";
    observationEditKindBadge.hidden = true;
    observationEditKindBadge.textContent = "";
    if (syncInputs) {
      syncObservationFormInputsFromState();
    }
    return;
  }

  observationForm.hidden = false;
  observationFormTitle.textContent = "Edit Observation";

  if (observationsState.editingKind) {
    observationEditKindBadge.hidden = false;
    observationEditKindBadge.textContent = formatObservationKindLabel(
      observationsState.editingKind,
    );
  } else {
    observationEditKindBadge.hidden = true;
    observationEditKindBadge.textContent = "";
  }

  if (observationsState.editorError) {
    observationFormError.hidden = false;
    observationFormError.textContent = observationsState.editorError;
  } else {
    observationFormError.hidden = true;
    observationFormError.textContent = "";
  }

  if (syncInputs) {
    syncObservationFormInputsFromState();
  }

  const formDisabled =
    observationsState.isSavingObservation || learnerDataMutationGuard.isLocked();
  observationTitleInput.disabled = formDisabled;
  observationDescriptionInput.disabled = formDisabled;
  observationSubmitBtn.disabled = formDisabled;
  observationSubmitBtn.textContent = observationsState.isSavingObservation
    ? "Saving…"
    : "Save Changes";
}

function renderObservationEvidencePanel(): void {
  const targetId = observationsState.evidenceObservationId;
  if (!targetId) {
    observationEvidencePanel.hidden = true;
    observationEvidenceTarget.textContent = "";
    observationEvidenceError.hidden = true;
    observationEvidenceError.textContent = "";
    observationEvidenceList.replaceChildren();
    observationEvidenceList.hidden = true;
    return;
  }

  const targetObservation = observationsState.items.find(
    (item) => item.id === targetId,
  );
  observationEvidencePanel.hidden = false;
  observationEvidenceTarget.textContent = targetObservation
    ? `For: ${targetObservation.title}`
    : "";

  if (observationsState.evidenceError) {
    observationEvidenceError.hidden = false;
    observationEvidenceError.textContent = observationsState.evidenceError;
  } else {
    observationEvidenceError.hidden = true;
    observationEvidenceError.textContent = "";
  }

  observationEvidenceLoading.hidden = !observationsState.isLoadingEvidence;
  observationEvidenceList.replaceChildren();

  if (observationsState.isLoadingEvidence) {
    observationEvidenceEmpty.hidden = true;
    observationEvidenceList.hidden = true;
  } else if (observationsState.evidenceItems.length === 0) {
    observationEvidenceEmpty.hidden = false;
    observationEvidenceList.hidden = true;
  } else {
    observationEvidenceEmpty.hidden = true;
    observationEvidenceList.hidden = false;

    for (const evidence of observationsState.evidenceItems) {
      const li = document.createElement("li");
      li.className = "evidence-item";

      const mainEl = document.createElement("div");
      mainEl.className = "evidence-item-main";

      const topicEl = document.createElement("span");
      topicEl.className = "evidence-item-topic";
      topicEl.textContent = evidence.session.topic;

      const metaEl = document.createElement("span");
      metaEl.className = "evidence-item-meta";
      metaEl.textContent = `${formatPracticeSessionStatusLabel(evidence.session)} · ${formatSessionTimestamp(evidence.session.startedAt)}`;

      mainEl.append(topicEl, metaEl);

      if (evidence.note.length > 0) {
        const noteEl = document.createElement("p");
        noteEl.className = "evidence-item-note";
        noteEl.textContent = evidence.note;
        mainEl.append(noteEl);
      }

      li.append(mainEl);
      observationEvidenceList.appendChild(li);
    }
  }
}

function renderObservationsSection(syncFormInputs = false): void {
  const activePath = getActiveLearningPath();
  syncObservationsHeaderAndAvailability();

  observationsStatusFilter.value = observationsState.statusFilter;
  observationsKindFilter.value = observationsState.kindFilter;

  if (observationsState.error) {
    observationsErrorRow.hidden = false;
    observationsErrorBanner.hidden = false;
    observationsErrorBanner.textContent = observationsState.error;
  } else {
    observationsErrorRow.hidden = true;
    observationsErrorBanner.hidden = true;
    observationsErrorBanner.textContent = "";
  }
  retryObservationsBtn.disabled =
    observationsState.isLoadingList || !activePath;

  if (observationsState.notice) {
    observationsStatusNotice.hidden = false;
    observationsStatusNotice.textContent = observationsState.notice;
  } else {
    observationsStatusNotice.hidden = true;
    observationsStatusNotice.textContent = "";
  }

  renderObservationForm(syncFormInputs);

  observationsList.replaceChildren();
  let buttonToFocusAfterRender: HTMLButtonElement | null = null;
  if (
    !activePath ||
    observationsState.isLoadingList ||
    observationsState.items.length === 0
  ) {
    observationsList.hidden = true;
    observationsEmptyState.hidden = false;
    observationsEmptyState.textContent = getObservationEmptyStateMessage(
      observationsState,
      activePath?.targetLanguage,
    );
  } else {
    observationsEmptyState.hidden = true;
    observationsList.hidden = false;

    for (const observation of observationsState.items) {
      const li = document.createElement("li");
      li.className = "observation-item";
      li.dataset.observationId = observation.id;
      if (highlightedObservationId === observation.id) {
        li.classList.add("is-highlighted");
      }

      const header = document.createElement("div");
      header.className = "observation-item-header";

      const titleGroup = document.createElement("div");
      titleGroup.className = "observation-item-title-group";

      const titleEl = document.createElement("span");
      titleEl.className = "observation-item-title";
      titleEl.textContent = observation.title;

      const kindBadge = document.createElement("span");
      kindBadge.className = `observation-badge kind-${observation.kind}`;
      kindBadge.textContent = formatObservationKindLabel(observation.kind);

      const statusBadge = document.createElement("span");
      statusBadge.className = `observation-badge status-${observation.status}`;
      statusBadge.textContent = formatObservationStatusLabel(
        observation.status,
      );

      titleGroup.append(titleEl, kindBadge, statusBadge);

      const metaEl = document.createElement("span");
      metaEl.className = "observation-item-meta";
      metaEl.textContent = formatObservationEvidenceCount(
        observation.evidenceCount,
      );

      header.append(titleGroup, metaEl);

      const descriptionEl = document.createElement("p");
      descriptionEl.className = "observation-item-description";
      descriptionEl.textContent = observation.description;

      const actionsEl = document.createElement("div");
      actionsEl.className = "observation-item-actions";

      const deletionLocked = learnerDataMutationGuard.isLocked();

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "secondary observation-mutation-btn";
      editBtn.textContent = "Edit";
      editBtn.disabled = deletionLocked;
      editBtn.addEventListener("click", () => {
        if (!learnerDataMutationGuard.canMutate("observation_mutation")) {
          return;
        }
        observationFormFocusReturn.remember(editBtn);
        observationsState = openEditObservationForm(
          observationsState,
          observation,
        );
        renderObservationsSection(true);
        observationTitleInput.focus();
      });
      actionsEl.appendChild(editBtn);

      const evidenceBtn = document.createElement("button");
      evidenceBtn.type = "button";
      evidenceBtn.className = "secondary";
      const isEvidenceOpen =
        observationsState.evidenceObservationId === observation.id;
      evidenceBtn.classList.toggle("is-active", isEvidenceOpen);
      evidenceBtn.setAttribute("aria-expanded", String(isEvidenceOpen));
      evidenceBtn.textContent = `Evidence (${observation.evidenceCount})`;
      evidenceBtn.addEventListener("click", () => {
        evidencePanelFocusReturn.remember(evidenceBtn);
        void handleOpenObservationEvidence(observation.id);
      });
      actionsEl.appendChild(evidenceBtn);

      for (const statusAction of getAvailableObservationStatusActions(
        observation,
      )) {
        const statusBtn = document.createElement("button");
        statusBtn.type = "button";
        statusBtn.className = "secondary observation-mutation-btn";
        statusBtn.textContent = statusAction.label;
        statusBtn.disabled = deletionLocked;
        statusBtn.addEventListener("click", () => {
          void handleObservationStatusTransition(
            observation,
            statusAction.nextStatus,
          );
        });
        actionsEl.appendChild(statusBtn);
      }

      if (observationsState.pendingDeleteId === observation.id) {
        const confirmDeleteBtn = document.createElement("button");
        confirmDeleteBtn.type = "button";
        confirmDeleteBtn.className = "danger observation-mutation-btn";
        confirmDeleteBtn.textContent = "Confirm Delete";
        confirmDeleteBtn.disabled = deletionLocked;
        confirmDeleteBtn.addEventListener("click", () => {
          void handleDeleteObservation(observation);
        });

        const cancelDeleteBtn = document.createElement("button");
        cancelDeleteBtn.type = "button";
        cancelDeleteBtn.className = "secondary";
        cancelDeleteBtn.textContent = "Cancel";
        cancelDeleteBtn.addEventListener("click", () => {
          lastObservationDeleteButtonFocusId = observation.id;
          observationsState = { ...observationsState, pendingDeleteId: null };
          renderObservationsSection(false);
        });

        if (lastObservationDeleteButtonFocusId === `confirm:${observation.id}`) {
          buttonToFocusAfterRender = confirmDeleteBtn;
        }
        actionsEl.append(confirmDeleteBtn, cancelDeleteBtn);
      } else {
        const deleteBtn = document.createElement("button");
        deleteBtn.type = "button";
        deleteBtn.className = "danger observation-mutation-btn";
        deleteBtn.textContent = "Delete";
        deleteBtn.disabled = deletionLocked;
        deleteBtn.addEventListener("click", () => {
          if (!learnerDataMutationGuard.canMutate("observation_mutation")) {
            return;
          }
          lastObservationDeleteButtonFocusId = `confirm:${observation.id}`;
          observationsState = {
            ...observationsState,
            pendingDeleteId: observation.id,
          };
          renderObservationsSection(false);
        });
        if (lastObservationDeleteButtonFocusId === observation.id) {
          buttonToFocusAfterRender = deleteBtn;
        }
        actionsEl.appendChild(deleteBtn);
      }

      li.append(header, descriptionEl, actionsEl);
      observationsList.appendChild(li);
    }
  }

  if (buttonToFocusAfterRender) {
    lastObservationDeleteButtonFocusId = null;
    buttonToFocusAfterRender.focus();
  }

  renderObservationEvidencePanel();
}

async function loadObservationsForActivePath(): Promise<void> {
  const epoch = dataResetEpoch.current;
  const learnerId = activeLearnerId;
  const activePath = getActiveLearningPath();
  const contextKey = buildObservationsContextKey(
    learnerId,
    activePath?.id ?? null,
  );
  if (!learnerId || !activePath || !contextKey) {
    renderObservationsSection(false);
    return;
  }

  const started = beginObservationsListLoad(observationsState, contextKey);
  observationsState = started.nextState;
  renderObservationsSection(false);

  const url = buildObservationsListUrl(learnerId, activePath.id, {
    status: observationsState.statusFilter,
    kind: observationsState.kindFilter,
    q: observationsState.searchQuery,
  });

  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
    });
    if (!dataResetEpoch.isCurrent(epoch)) {
      return;
    }
    if (!response.ok) {
      const errorMessage = await readApiError(response);
      if (!dataResetEpoch.isCurrent(epoch)) {
        return;
      }
      const nextState = applyObservationsListFailed(
        observationsState,
        errorMessage,
        started.guard,
      );
      if (nextState !== observationsState) {
        observationsState = nextState;
        renderObservationsSection(false);
      }
      return;
    }

    const payload = (await response.json()) as { data: LearningObservation[] };
    if (!dataResetEpoch.isCurrent(epoch)) {
      return;
    }
    const nextState = applyObservationsListLoaded(
      observationsState,
      payload.data,
      started.guard,
    );
    if (nextState !== observationsState) {
      observationsState = nextState;
      renderObservationsSection(false);
    }
  } catch (error) {
    if (!dataResetEpoch.isCurrent(epoch)) {
      return;
    }
    const errorMessage =
      error instanceof Error
        ? error.message
        : "Failed to load learning observations.";
    const nextState = applyObservationsListFailed(
      observationsState,
      errorMessage,
      started.guard,
    );
    if (nextState !== observationsState) {
      observationsState = nextState;
      renderObservationsSection(false);
    }
  }
}

async function syncObservationsContextAndReload(): Promise<void> {
  const nextContextKey = buildObservationsContextKey(
    activeLearnerId,
    activeLearningPathId,
  );
  if (observationsSearchTimer !== null) {
    window.clearTimeout(observationsSearchTimer);
    observationsSearchTimer = null;
  }

  if (nextContextKey !== observationsState.contextKey) {
    observationsState = resetObservationsForContext(
      observationsState,
      nextContextKey,
    );
    sessionAnalysisPoller.resetForContext(nextContextKey);
    if (sessionFinalizer.getPendingRetry() !== null) {
      renderSessionAnalysisStatus(
        FINALIZE_FAILED_MESSAGE,
        "finalization_failed",
      );
    }
    observationsSearchInput.value = "";
    renderObservationsSection(true);
  }

  if (nextContextKey) {
    await loadObservationsForActivePath();
  }
}

async function handleObservationStatusTransition(
  observation: LearningObservation,
  nextStatus: LearningObservationStatus,
): Promise<void> {
  const epoch = dataResetEpoch.current;
  const learnerId = activeLearnerId;
  const activePath = getActiveLearningPath();
  const contextKey = buildObservationsContextKey(
    learnerId,
    activePath?.id ?? null,
  );
  if (!learnerId || !activePath || !contextKey) {
    return;
  }

  let shouldReloadObservations = false;
  await learnerDataMutationGuard.runAsync("observation_mutation", async () => {
    try {
      const response = await fetch(
        buildObservationItemUrl(learnerId, activePath.id, observation.id),
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ status: nextStatus }),
        },
      );

      if (
        !dataResetEpoch.isCurrent(epoch) ||
        observationsState.contextKey !== contextKey
      ) {
        return;
      }

      if (!response.ok) {
        const errorMessage = await readApiError(response);
        if (
          !dataResetEpoch.isCurrent(epoch) ||
          observationsState.contextKey !== contextKey
        ) {
          return;
        }
        observationsState = {
          ...observationsState,
          error: errorMessage,
          notice: null,
        };
        renderObservationsSection(false);
        return;
      }

      observationsState = {
        ...observationsState,
        error: null,
        notice: `Marked "${observation.title}" as ${formatObservationStatusLabel(nextStatus).toLowerCase()}.`,
        pendingDeleteId: null,
      };
      shouldReloadObservations = true;
    } catch (error) {
      if (
        !dataResetEpoch.isCurrent(epoch) ||
        observationsState.contextKey !== contextKey
      ) {
        return;
      }
      observationsState = {
        ...observationsState,
        error:
          error instanceof Error
            ? error.message
            : "Failed to update observation status.",
        notice: null,
      };
      renderObservationsSection(false);
    }
  });

  if (
    shouldReloadObservations &&
    dataResetEpoch.isCurrent(epoch) &&
    observationsState.contextKey === contextKey
  ) {
    await Promise.all([
      loadObservationsForActivePath(),
      loadLearningIntelligenceForActivePath(),
    ]);
  }
}

async function handleDeleteObservation(
  observation: LearningObservation,
): Promise<void> {
  const epoch = dataResetEpoch.current;
  const learnerId = activeLearnerId;
  const activePath = getActiveLearningPath();
  const contextKey = buildObservationsContextKey(
    learnerId,
    activePath?.id ?? null,
  );
  if (!learnerId || !activePath || !contextKey) {
    return;
  }

  let shouldReloadObservations = false;
  await learnerDataMutationGuard.runAsync("observation_mutation", async () => {
    try {
      const response = await fetch(
        buildObservationItemUrl(learnerId, activePath.id, observation.id),
        {
          method: "DELETE",
        },
      );

      if (
        !dataResetEpoch.isCurrent(epoch) ||
        observationsState.contextKey !== contextKey
      ) {
        return;
      }

      if (!response.ok) {
        const errorMessage = await readApiError(response);
        if (
          !dataResetEpoch.isCurrent(epoch) ||
          observationsState.contextKey !== contextKey
        ) {
          return;
        }
        observationsState = {
          ...observationsState,
          error: errorMessage,
          notice: null,
        };
        renderObservationsSection(false);
        return;
      }

      if (observationsState.evidenceObservationId === observation.id) {
        observationsState = closeObservationEvidencePanel(observationsState);
      }
      if (observationsState.editingObservationId === observation.id) {
        observationsState = closeObservationForm(observationsState);
      }

      observationsState = {
        ...observationsState,
        error: null,
        notice: `Deleted "${observation.title}".`,
        pendingDeleteId: null,
      };
      shouldReloadObservations = true;
    } catch (error) {
      if (
        !dataResetEpoch.isCurrent(epoch) ||
        observationsState.contextKey !== contextKey
      ) {
        return;
      }
      observationsState = {
        ...observationsState,
        error:
          error instanceof Error
            ? error.message
            : "Failed to delete observation.",
        notice: null,
      };
      renderObservationsSection(false);
    }
  });

  if (
    shouldReloadObservations &&
    dataResetEpoch.isCurrent(epoch) &&
    observationsState.contextKey === contextKey
  ) {
    await Promise.all([
      loadObservationsForActivePath(),
      loadLearningIntelligenceForActivePath(),
    ]);
  }
}

async function handleOpenObservationEvidence(
  observationId: string,
): Promise<void> {
  const epoch = dataResetEpoch.current;
  const learnerId = activeLearnerId;
  const activePath = getActiveLearningPath();
  if (!learnerId || !activePath) {
    return;
  }

  const opened = openObservationEvidencePanel(observationsState, observationId);
  observationsState = opened.nextState;
  renderObservationsSection(false);
  scrollElementIntoViewSafely(observationEvidencePanel, "nearest");
  closeObservationEvidenceBtn.focus();

  try {
    const response = await fetch(
      buildObservationEvidenceUrl(learnerId, activePath.id, observationId),
      {
        headers: { Accept: "application/json" },
      },
    );
    if (!dataResetEpoch.isCurrent(epoch)) {
      return;
    }
    if (!response.ok) {
      const errorMessage = await readApiError(response);
      if (!dataResetEpoch.isCurrent(epoch)) {
        return;
      }
      const nextState = applyEvidenceLoadFailed(
        observationsState,
        errorMessage,
        opened.guard,
      );
      if (nextState !== observationsState) {
        observationsState = nextState;
        renderObservationEvidencePanel();
      }
      return;
    }

    const payload = (await response.json()) as {
      data: LearningObservationEvidence[];
    };
    if (!dataResetEpoch.isCurrent(epoch)) {
      return;
    }
    const nextState = applyEvidenceLoaded(
      observationsState,
      payload.data,
      opened.guard,
    );
    if (nextState !== observationsState) {
      observationsState = nextState;
      renderObservationEvidencePanel();
    }
  } catch (error) {
    if (!dataResetEpoch.isCurrent(epoch)) {
      return;
    }
    const errorMessage =
      error instanceof Error
        ? error.message
        : "Failed to load evidence sessions.";
    const nextState = applyEvidenceLoadFailed(
      observationsState,
      errorMessage,
      opened.guard,
    );
    if (nextState !== observationsState) {
      observationsState = nextState;
      renderObservationEvidencePanel();
    }
  }
}

function showVocabError(message: string | null): void {
  vocabLoadError = message;
  if (!message) {
    vocabErrorRow.hidden = true;
    vocabErrorBanner.hidden = true;
    vocabErrorBanner.textContent = "";
    vocabFormError.hidden = true;
    vocabFormError.textContent = "";
    return;
  }
  vocabFormError.hidden = false;
  vocabFormError.textContent = message;
  if (vocabFormHost.getCurrentTarget() !== "practice_drawer") {
    vocabErrorRow.hidden = false;
    vocabErrorBanner.hidden = false;
    vocabErrorBanner.textContent = message;
  } else {
    vocabErrorRow.hidden = true;
    vocabErrorBanner.hidden = true;
    vocabErrorBanner.textContent = "";
  }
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

function closePracticeVocabDrawer(restoreFocus = false): void {
  const wasOpen = !practiceVocabDrawer.hidden;
  practiceVocabDrawer.hidden = true;
  conversationStage.classList.remove("has-drawer");
  if (vocabFormHost.getCurrentTarget() === "practice_drawer") {
    vocabFormHost.mountIn("vocabulary");
  }
  if (wasOpen && restoreFocus) {
    vocabDrawerFocusReturn.restore(
      document.querySelector<HTMLElement>("#tutorTranscriptViewport"),
      startBtn,
    );
  }
}

function closeVocabForm(restoreFocus = false): void {
  const wasInDrawer = vocabFormHost.getCurrentTarget() === "practice_drawer";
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
  vocabFormError.hidden = true;
  vocabFormError.textContent = "";
  setVocabProvenanceNotice(null);
  if (wasInDrawer) {
    closePracticeVocabDrawer(restoreFocus);
  } else if (restoreFocus) {
    vocabDrawerFocusReturn.restore(addVocabBtn);
  }
}

function openVocabCreateForm(prefill?: {
  term?: string;
  exampleSentence?: string;
  sourceSessionId?: string | null;
  provenanceMessage?: string | null;
  fromTranscript?: boolean;
  mountTarget?: "vocabulary" | "practice_drawer";
}): void {
  const mountTarget = prefill?.mountTarget ?? "vocabulary";
  vocabFormHost.mountIn(mountTarget);
  if (mountTarget === "practice_drawer") {
    practiceVocabDrawer.hidden = false;
    conversationStage.classList.add("has-drawer");
  } else {
    practiceVocabDrawer.hidden = true;
    conversationStage.classList.remove("has-drawer");
  }
  vocabEditingItemId = null;
  vocabDraftSourceSessionId = prefill?.sourceSessionId ?? null;
  vocabDraftFromTranscript = prefill?.fromTranscript ?? false;
  vocabFormTitle.textContent =
    mountTarget === "practice_drawer"
      ? "Save Phrase to Vocabulary"
      : "Add Vocabulary Entry";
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

function openVocabEditForm(
  item: VocabularyItem,
  triggerElement?: HTMLElement | null,
): void {
  vocabDrawerFocusReturn.remember(
    triggerElement ?? (document.activeElement as HTMLElement | null),
  );
  vocabFormHost.mountIn("vocabulary");
  practiceVocabDrawer.hidden = true;
  conversationStage.classList.remove("has-drawer");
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
  scrollElementIntoViewSafely(vocabForm, "nearest");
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
  addVocabBtn.disabled = !hasContext || learnerDataMutationGuard.isLocked();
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

  if (hasContext && reviewState.dueCount !== null && reviewState.dueCount > 0) {
    navVocabDueCount.hidden = false;
    navVocabDueCount.textContent = `(${reviewState.dueCount})`;
  } else {
    navVocabDueCount.hidden = true;
    navVocabDueCount.textContent = "";
  }

  if (!hasContext) {
    vocabReviewHeroText.textContent =
      "Select a learner and learning path to check due vocabulary reviews.";
  } else if (reviewState.isLoading && reviewState.dueCount === null) {
    vocabReviewHeroText.textContent = `Checking due ${activePath?.targetLanguage ?? ""} reviews…`;
  } else if (reviewState.dueCount === 0) {
    vocabReviewHeroText.textContent = `All caught up — no ${activePath?.targetLanguage ?? ""} vocabulary items are due right now.`;
  } else if (reviewState.dueCount === 1) {
    vocabReviewHeroText.textContent = `1 ${activePath?.targetLanguage ?? ""} vocabulary entry is ready for spaced-repetition recall.`;
  } else if (reviewState.dueCount !== null) {
    vocabReviewHeroText.textContent = `${reviewState.dueCount} ${activePath?.targetLanguage ?? ""} vocabulary entries are ready for spaced-repetition recall.`;
  } else {
    vocabReviewHeroText.textContent =
      "Recall each word before revealing its meaning, then rate how well you remembered it.";
  }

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
    reviewErrorRow.hidden = false;
    reviewErrorBanner.hidden = false;
    reviewErrorBanner.textContent = reviewState.error;
  } else {
    reviewErrorRow.hidden = true;
    reviewErrorBanner.hidden = true;
    reviewErrorBanner.textContent = "";
  }
  retryReviewQueueBtn.disabled = reviewState.isLoading || !hasContext;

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
    reviewCardProgress.hidden = true;
    reviewCardProgress.textContent = "";
    reviewEmptyState.hidden = false;
    reviewEmptyState.textContent =
      getReviewEmptyStateMessage(reviewState, activePath?.targetLanguage ?? null) ??
      "Could not refresh the due review queue. Select Retry to try again.";
    return;
  }

  reviewEmptyState.hidden = true;
  reviewCard.hidden = false;
  reviewCardProgress.hidden = false;
  reviewCardProgress.textContent = `· Showing next of ${reviewState.items.length} loaded`;
  reviewCardTerm.textContent = current.item.term;

  if (current.item.partOfSpeech) {
    reviewCardPos.hidden = false;
    reviewCardPos.textContent = formatPartOfSpeechLabel(current.item.partOfSpeech);
  } else {
    reviewCardPos.hidden = true;
    reviewCardPos.textContent = "";
  }

  reviewCardStateBadge.textContent = formatReviewCardStageLabel(
    current.reviewState.cardState,
    current.reviewState.repetitions,
  );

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

  const ratingsDisabled =
    reviewState.isLoading ||
    reviewState.isSubmitting ||
    learnerDataMutationGuard.isLocked();
  for (const button of reviewRatingButtons) {
    button.disabled = ratingsDisabled;
  }
}

async function loadReviewQueueForActivePath(): Promise<void> {
  const epoch = dataResetEpoch.current;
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
      !dataResetEpoch.isCurrent(epoch) ||
      requestSeq !== reviewQueueRequestSeq ||
      activeLearnerId !== learnerId ||
      activeLearningPathId !== requestedPathId
    ) {
      return;
    }

    if (!response.ok) {
      const errorMessage = await readApiError(response);
      if (
        !dataResetEpoch.isCurrent(epoch) ||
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
      !dataResetEpoch.isCurrent(epoch) ||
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
      !dataResetEpoch.isCurrent(epoch) ||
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
  const epoch = dataResetEpoch.current;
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
  let shouldRefreshQueue = false;

  await learnerDataMutationGuard.runAsync("vocabulary_review", async () => {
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
        !dataResetEpoch.isCurrent(epoch) ||
        activeLearnerId !== learnerId ||
        activeLearningPathId !== activePath.id ||
        reviewState.contextKey !== requestContextKey
      ) {
        return;
      }

      if (!response.ok) {
        const errorMessage = await readApiError(response);
        if (
          !dataResetEpoch.isCurrent(epoch) ||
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
          shouldRefreshQueue = true;
        }
        return;
      }

      const payload = (await response.json()) as {
        data: SubmitVocabularyReviewResponse;
      };
      if (
        !dataResetEpoch.isCurrent(epoch) ||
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
      shouldRefreshQueue = true;
    } catch (error) {
      if (
        !dataResetEpoch.isCurrent(epoch) ||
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
  });

  if (
    shouldRefreshQueue &&
    dataResetEpoch.isCurrent(epoch) &&
    activeLearnerId === learnerId &&
    activeLearningPathId === activePath.id &&
    reviewState.contextKey === requestContextKey
  ) {
    await Promise.all([
      loadReviewQueueForActivePath(),
      loadLearningIntelligenceForActivePath(),
    ]);
  }
}

function renderVocabularyList(): void {
  const activePath = getActiveLearningPath();
  vocabList.replaceChildren();
  vocabLoadingState.hidden = !isVocabLoading;
  retryVocabBtn.disabled = isVocabLoading || !activePath;

  if (!activeLearnerId || !activePath) {
    vocabList.hidden = true;
    vocabEmptyState.hidden = false;
    vocabEmptyState.textContent =
      "Select a learner and learning path to view or add vocabulary.";
    return;
  }

  if (isVocabLoading) {
    vocabList.hidden = true;
    vocabEmptyState.hidden = true;
    return;
  }

  if (vocabItems.length === 0) {
    vocabList.hidden = true;
    if (vocabLoadError) {
      vocabEmptyState.hidden = true;
      return;
    }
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
  let buttonToFocusAfterRender: HTMLButtonElement | null = null;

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
      posEl.className = "vocab-pos-label";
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

    const deletionLocked = learnerDataMutationGuard.isLocked();

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "secondary vocab-mutation-btn";
    editBtn.textContent = "Edit";
    editBtn.disabled = deletionLocked;
    editBtn.addEventListener("click", () => {
      if (!learnerDataMutationGuard.canMutate("vocabulary_mutation")) {
        return;
      }
      openVocabEditForm(item, editBtn);
    });
    actionsEl.appendChild(editBtn);

    if (item.status === "active") {
      const archiveBtn = document.createElement("button");
      archiveBtn.type = "button";
      archiveBtn.className = "secondary vocab-mutation-btn";
      archiveBtn.textContent = "Archive";
      archiveBtn.disabled = deletionLocked;
      archiveBtn.addEventListener("click", () => {
        void updateVocabularyStatus(item, "archived");
      });
      actionsEl.appendChild(archiveBtn);
    } else {
      const restoreBtn = document.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.className = "primary-btn vocab-mutation-btn";
      restoreBtn.textContent = "Restore";
      restoreBtn.disabled = deletionLocked;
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
        confirmBtn.className = "danger vocab-mutation-btn";
        confirmBtn.textContent = "Confirm permanent delete";
        confirmBtn.disabled = deletionLocked;
        confirmBtn.addEventListener("click", () => {
          void deleteVocabularyItemPermanently(item);
        });

        const cancelDeleteBtn = document.createElement("button");
        cancelDeleteBtn.type = "button";
        cancelDeleteBtn.className = "secondary";
        cancelDeleteBtn.textContent = "Cancel";
        cancelDeleteBtn.addEventListener("click", () => {
          lastVocabDeleteButtonFocusId = item.id;
          vocabPendingDeleteItemId = null;
          renderVocabularyList();
        });

        if (lastVocabDeleteButtonFocusId === `confirm:${item.id}`) {
          buttonToFocusAfterRender = confirmBtn;
        }
        actionsEl.append(confirmText, confirmBtn, cancelDeleteBtn);
      } else {
        const deleteBtn = document.createElement("button");
        deleteBtn.type = "button";
        deleteBtn.className = "danger vocab-mutation-btn";
        deleteBtn.textContent = "Delete permanently";
        deleteBtn.disabled = deletionLocked;
        deleteBtn.addEventListener("click", () => {
          if (!learnerDataMutationGuard.canMutate("vocabulary_mutation")) {
            return;
          }
          showVocabError(null);
          showVocabNotice(null);
          lastVocabDeleteButtonFocusId = `confirm:${item.id}`;
          vocabPendingDeleteItemId = item.id;
          renderVocabularyList();
        });
        if (lastVocabDeleteButtonFocusId === item.id) {
          buttonToFocusAfterRender = deleteBtn;
        }
        actionsEl.appendChild(deleteBtn);
      }
    }

    li.appendChild(actionsEl);
    vocabList.appendChild(li);
  }

  if (buttonToFocusAfterRender) {
    lastVocabDeleteButtonFocusId = null;
    buttonToFocusAfterRender.focus();
  }
}

async function loadVocabularyForActivePath(): Promise<void> {
  const epoch = dataResetEpoch.current;
  const requestSeq = ++vocabLoadRequestSeq;
  const learnerId = activeLearnerId;
  const activePath = getActiveLearningPath();

  if (!learnerId || !activePath) {
    isVocabLoading = false;
    vocabItems = [];
    vocabPendingDeleteItemId = null;
    showVocabError(null);
    renderVocabularyList();
    return;
  }

  const requestedPathId = activePath.id;
  const query = new URLSearchParams({ status: vocabStatusView });
  const trimmedSearch = vocabSearchQuery.trim();
  if (trimmedSearch.length > 0) {
    query.set("q", trimmedSearch);
  }

  isVocabLoading = true;
  showVocabError(null);
  renderVocabularyList();

  try {
    const response = await fetch(
      `/api/learners/${learnerId}/paths/${requestedPathId}/vocabulary?${query.toString()}`,
      {
        headers: { Accept: "application/json" },
      },
    );

    if (
      !dataResetEpoch.isCurrent(epoch) ||
      requestSeq !== vocabLoadRequestSeq ||
      activeLearnerId !== learnerId ||
      activeLearningPathId !== requestedPathId
    ) {
      return;
    }

    if (!response.ok) {
      const errorMessage = await readApiError(response);
      if (
        !dataResetEpoch.isCurrent(epoch) ||
        requestSeq !== vocabLoadRequestSeq ||
        activeLearnerId !== learnerId ||
        activeLearningPathId !== requestedPathId
      ) {
        return;
      }
      isVocabLoading = false;
      vocabItems = [];
      showVocabError(errorMessage);
      renderVocabularyList();
      return;
    }

    const payload = (await response.json()) as { data?: VocabularyItem[] };
    if (
      !dataResetEpoch.isCurrent(epoch) ||
      requestSeq !== vocabLoadRequestSeq ||
      activeLearnerId !== learnerId ||
      activeLearningPathId !== requestedPathId
    ) {
      return;
    }

    if (!Array.isArray(payload?.data)) {
      isVocabLoading = false;
      vocabItems = [];
      showVocabError("Received an unexpected vocabulary response.");
      renderVocabularyList();
      return;
    }

    isVocabLoading = false;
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
      !dataResetEpoch.isCurrent(epoch) ||
      requestSeq !== vocabLoadRequestSeq ||
      activeLearnerId !== learnerId ||
      activeLearningPathId !== requestedPathId
    ) {
      return;
    }
    isVocabLoading = false;
    vocabItems = [];
    showVocabError(
      error instanceof Error
        ? error.message
        : "Failed to load vocabulary for this learning path.",
    );
    renderVocabularyList();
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
    isVocabLoading = false;
    vocabPendingDeleteItemId = null;
    closeVocabForm(false);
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
  const epoch = dataResetEpoch.current;
  const learnerId = activeLearnerId;
  const pathId = activeLearningPathId;
  if (!learnerId || !pathId) {
    return;
  }

  let shouldReloadVocabulary = false;
  await learnerDataMutationGuard.runAsync("vocabulary_mutation", async () => {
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

      if (
        !dataResetEpoch.isCurrent(epoch) ||
        activeLearnerId !== learnerId ||
        activeLearningPathId !== pathId
      ) {
        return;
      }

      if (!response.ok) {
        const errorMessage = await readApiError(response);
        if (
          !dataResetEpoch.isCurrent(epoch) ||
          activeLearnerId !== learnerId ||
          activeLearningPathId !== pathId
        ) {
          return;
        }
        showVocabError(errorMessage);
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
      shouldReloadVocabulary = true;
    } catch (error) {
      if (
        !dataResetEpoch.isCurrent(epoch) ||
        activeLearnerId !== learnerId ||
        activeLearningPathId !== pathId
      ) {
        return;
      }
      showVocabError(
        error instanceof Error
          ? error.message
          : "Failed to update vocabulary status.",
      );
    }
  });

  if (
    shouldReloadVocabulary &&
    dataResetEpoch.isCurrent(epoch) &&
    activeLearnerId === learnerId &&
    activeLearningPathId === pathId
  ) {
    await Promise.all([
      loadVocabularyForActivePath(),
      loadReviewQueueForActivePath(),
      loadLearningIntelligenceForActivePath(),
    ]);
  }
}

async function deleteVocabularyItemPermanently(
  item: VocabularyItem,
): Promise<void> {
  const epoch = dataResetEpoch.current;
  const learnerId = activeLearnerId;
  const pathId = activeLearningPathId;
  if (!learnerId || !pathId) {
    return;
  }

  let shouldReloadVocabulary = false;
  await learnerDataMutationGuard.runAsync("vocabulary_mutation", async () => {
    showVocabError(null);
    showVocabNotice(null);

    try {
      const response = await fetch(
        `/api/learners/${learnerId}/paths/${pathId}/vocabulary/${item.id}`,
        {
          method: "DELETE",
        },
      );

      if (
        !dataResetEpoch.isCurrent(epoch) ||
        activeLearnerId !== learnerId ||
        activeLearningPathId !== pathId
      ) {
        return;
      }

      if (!response.ok) {
        const errorMessage = await readApiError(response);
        if (
          !dataResetEpoch.isCurrent(epoch) ||
          activeLearnerId !== learnerId ||
          activeLearningPathId !== pathId
        ) {
          return;
        }
        showVocabError(errorMessage);
        return;
      }

      vocabPendingDeleteItemId = null;
      if (vocabEditingItemId === item.id) {
        closeVocabForm();
      }
      showVocabNotice(`Permanently deleted "${item.term}".`);
      shouldReloadVocabulary = true;
    } catch (error) {
      if (
        !dataResetEpoch.isCurrent(epoch) ||
        activeLearnerId !== learnerId ||
        activeLearningPathId !== pathId
      ) {
        return;
      }
      showVocabError(
        error instanceof Error
          ? error.message
          : "Failed to permanently delete vocabulary entry.",
      );
    }
  });

  if (
    shouldReloadVocabulary &&
    dataResetEpoch.isCurrent(epoch) &&
    activeLearnerId === learnerId &&
    activeLearningPathId === pathId
  ) {
    await Promise.all([
      loadVocabularyForActivePath(),
      loadReviewQueueForActivePath(),
      loadLearningIntelligenceForActivePath(),
    ]);
  }
}

function handleTutorTranscriptCapture(
  capture: TranscriptVocabularyCapture,
): void {
  if (!learnerDataMutationGuard.canMutate("vocabulary_mutation")) {
    return;
  }
  vocabDrawerFocusReturn.remember(document.activeElement as HTMLElement | null);
  showVocabNotice(null);
  showPracticeCaptureNotice(null);

  const result = buildVocabularyCapturePrefill({
    messageText: capture.messageText,
    selectedText: capture.selectedText,
    transcriptContext: transcriptProvenance,
    activeLearnerId,
    activeLearningPathId,
  });

  if (!result.ok) {
    showError(result.reason);
    return;
  }

  showError(null);
  const provenanceMessage = result.prefill.sourceSessionId
    ? `Prefilled from tutor message (linked to current ${transcriptProvenance?.targetLanguage ?? ""} session).`
    : "Prefilled from tutor message (review and confirm before saving).";

  openVocabCreateForm({
    term: result.prefill.term,
    exampleSentence: result.prefill.exampleSentence,
    sourceSessionId: result.prefill.sourceSessionId,
    provenanceMessage,
    fromTranscript: true,
    mountTarget: "practice_drawer",
  });
  showVocabError(result.prefill.warning);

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
  const previousState = currentVoiceState;
  currentVoiceState = state;
  connStateEl.textContent = formatVoiceConnectionLabel(state);
  connStateEl.dataset.voiceState = state;
  isVoiceBusy = isVoiceContextLocked(state);

  syncVoiceStartControlsDisabled();
  stopBtn.disabled = !isVoiceBusy;
  interruptBtn.disabled = state !== "tutor_speaking";
  setContextControlsLocked(isVoiceBusy || learnerDataMutationGuard.isLocked());
  renderActiveSessionBanner();
  renderLocalDataControls();

  if (previousState !== state) {
    const announcement = formatVoiceStatusAnnouncement(
      state,
      getActiveLearningPath()?.targetLanguage,
    );
    liveAnnouncer.announce(announcement);
  }
}

function setMicState(state: MicPermissionState): void {
  const previousState = currentMicState;
  currentMicState = state;
  micStateEl.textContent = formatVoiceMicLabel(state);
  const announcement = formatVoiceMicAnnouncement(state, previousState);
  if (announcement) {
    liveAnnouncer.announce(announcement);
  }
}

async function finalizePracticeSession(
  status: "completed" | "cancelled",
  transcriptSnapshot: readonly SessionTranscriptMessage[],
  sessionIdOverride?: string,
): Promise<void> {
  const epoch = dataResetEpoch.current;
  sessionHeartbeat.stop();
  const sessionId = sessionIdOverride ?? activePracticeSessionId;
  if (!sessionIdOverride) {
    activePracticeSessionId = null;
  }
  if (!sessionId) return;

  const contextKey = buildObservationsContextKey(
    activeLearnerId,
    activeLearningPathId,
  );
  const result = await sessionFinalizer.finalize(
    sessionId,
    status,
    transcriptSnapshot,
    contextKey,
  );

  if (!dataResetEpoch.isCurrent(epoch) || result.outcome === "ignored") {
    return;
  }

  await loadRecentSessionsForActivePath();

  const currentContextKey = buildObservationsContextKey(
    activeLearnerId,
    activeLearningPathId,
  );
  if (
    !dataResetEpoch.isCurrent(epoch) ||
    contextKey === null ||
    contextKey !== currentContextKey
  ) {
    return;
  }

  if (result.outcome === "succeeded") {
    sessionAnalysisPoller.track(result.data.analysis, contextKey);
    return;
  }

  renderSessionAnalysisStatus(result.message, "finalization_failed");
}

const voiceClient = new VoiceTutorClient({
  onStateChange: setConnectionState,
  onMicStateChange: setMicState,
  onTranscriptsChange: (userMessages, tutorMessages, orderedMessages) => {
    sessionTranscriptCapture.update(
      userMessages,
      tutorMessages,
      orderedMessages,
    );
    userTranscriptPanel.update(userMessages, "Listening…");
    tutorTranscriptPanel.update(tutorMessages, "Waiting for tutor…");
  },
  onError: (message) => showError(message),
  onUnexpectedDisconnect: () => {
    const snapshot = sessionTranscriptCapture.snapshot();
    if (!activePracticeSessionId) {
      lateSessionFinalizer.record("cancelled", snapshot);
    }
    void finalizePracticeSession("cancelled", snapshot);
  },
});

async function checkApiHealth(): Promise<void> {
  try {
    const response = await fetch("/api/health", {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const health = (await response.json()) as HealthResponse;
    if (health.status !== "ok") throw new Error("Service health check failed");

    apiStatus.textContent = "Service online";
    statusDot.classList.add("online");
  } catch {
    apiStatus.textContent = "Service offline";
    statusDot.classList.remove("online");
  }
}

async function loadPathsForLearner(
  learnerId: string,
  preferredPathId?: string | null,
): Promise<void> {
  const epoch = dataResetEpoch.current;
  learningPaths = [];
  activeLearningPathId = null;
  highlightedObservationId = null;
  syncReflectionContext();
  recentSessionsLoader.resetForContext(null, null);
  syncPathUi();

  const result = await learningPathsLoader.load(learnerId);
  if (
    result.status === "ignored" ||
    !dataResetEpoch.isCurrent(epoch) ||
    activeLearnerId !== learnerId
  ) {
    return;
  }

  if (result.status !== "loaded") {
    learningPaths = [];
    activeLearningPathId = null;
    syncReflectionContext();
    recentSessionsLoader.resetForContext(null, null);
    syncPathUi();
    await Promise.all([
      syncLearningIntelligenceContextAndReload(),
      syncObservationsContextAndReload(),
      syncVocabularyContextAndReload(),
    ]);
    return;
  }

  learningPaths = [...result.paths];
  activeLearningPathId = pickActiveLearningPathId(
    learningPaths,
    preferredPathId,
  );
  syncReflectionContext();
  syncPathUi();
  await Promise.all([
    loadRecentSessionsForActivePath(),
    syncLearningIntelligenceContextAndReload(),
    syncObservationsContextAndReload(),
    syncVocabularyContextAndReload(),
  ]);
}

function renderEmptyLearnerSelect(): void {
  learnerSelect.replaceChildren();
  const createOption = document.createElement("option");
  createOption.value = "";
  createOption.textContent = "+ Create new learner";
  learnerSelect.appendChild(createOption);
  learnerSelect.value = "";
}

function applyLearnerToForm(learner: LearnerProfile | null): void {
  const previousLearnerId = activeLearnerId;
  activeLearnerId = learner?.id ?? null;
  displayNameInput.value = learner?.displayName ?? "";
  supportLanguageInput.value =
    learner?.supportLanguage ?? DEFAULT_NEW_SUPPORT_LANGUAGE;
  showPathNotice(null);
  showLearnerNotice(null);
  showPracticeCaptureNotice(null);
  highlightedObservationId = null;

  if (!learner || previousLearnerId !== activeLearnerId) {
    learningPaths = [];
    activeLearningPathId = null;
    learningPathsLoader.reset(activeLearnerId);
    recentSessionsLoader.resetForContext(null, null);
    syncReflectionContext();
    syncPathUi();
    void syncLearningIntelligenceContextAndReload();
    void syncObservationsContextAndReload();
    void syncVocabularyContextAndReload();
    return;
  }

  updateLanguageIndicator();
  renderLearningFocusSection();
  syncObservationsHeaderAndAvailability();
  syncVocabularyHeaderAndAvailability();
  updateOnboardingBanner();
}

/**
 * Centralized post-deletion reset: clears every learner-owned in-memory slice,
 * stops timers, cancels pending debounces, and advances epoch/sequence guards so
 * no pre-deletion asynchronous response can repopulate stale learner data.
 */
function resetAllLearnerDataInMemory(): void {
  dataResetEpoch.advance();
  learnersLoadRequestSeq += 1;
  vocabLoadRequestSeq += 1;
  reviewQueueRequestSeq += 1;
  activeVoiceAttempt += 1;

  if (vocabSearchTimer !== null) {
    window.clearTimeout(vocabSearchTimer);
    vocabSearchTimer = null;
  }
  if (observationsSearchTimer !== null) {
    window.clearTimeout(observationsSearchTimer);
    observationsSearchTimer = null;
  }

  sessionHeartbeat.stop();
  sessionAnalysisPoller.resetForContext(null);
  activePracticeSessionId = null;
  transcriptProvenance = null;
  sessionTranscriptCapture.reset();
  lateSessionFinalizer.reset();
  pendingFinalizationStartGuard.dismiss();
  sessionFinalizer.reset();
  isVocabSubmitting = false;
  isVocabLoading = false;
  vocabLoadError = null;
  isRetryingSessionFinalization = false;
  highlightedObservationId = null;

  learners = [];
  activeLearnerId = null;
  learningPaths = [];
  activeLearningPathId = null;
  learningPathsLoader.reset(null);
  recentSessionsLoader.resetForContext(null, null);
  renderEmptyLearnerSelect();
  displayNameInput.value = "";
  supportLanguageInput.value = DEFAULT_NEW_SUPPORT_LANGUAGE;
  showPathNotice(null);
  showLearnerNotice(null);
  showError(null);
  showSessionPersistenceWarning(null);
  showPracticeCaptureNotice(null);

  reflectionState = resetSessionSummaryForContext(reflectionState, null);

  vocabContextKey = null;
  vocabStatusView = "active";
  vocabSearchQuery = "";
  vocabSearchInput.value = "";
  vocabItems = [];
  vocabPendingDeleteItemId = null;
  closeVocabForm(false);
  showVocabError(null);
  showVocabNotice(null);

  reviewState = resetReviewStateForContext(null);

  observationsState = resetObservationsForContext(observationsState, null);
  observationsSearchInput.value = "";

  learningIntelligenceController.resetForContext(null, null);

  renderPendingDiscardConfirmation(false);
  renderSessionAnalysisStatus(null, null);
  userTranscriptPanel.reset("Waiting to start…");
  tutorTranscriptPanel.reset("Waiting to start…");
  liveAnnouncer.clear();

  syncPathUi();
  renderSessionReflectionEditor(true);
  renderObservationsSection(true);
  renderVocabularyList();
  renderReviewPanel();
  updateOnboardingBanner();
}

async function loadLearners(
  selectId?: string,
  preferredPathId?: string | null,
): Promise<ReloadAfterDeleteResult> {
  const epoch = dataResetEpoch.current;
  const requestSeq = ++learnersLoadRequestSeq;

  let response: Response;
  try {
    response = await fetch("/api/learners", {
      headers: { Accept: "application/json" },
    });
  } catch (error) {
    if (
      !dataResetEpoch.isCurrent(epoch) ||
      requestSeq !== learnersLoadRequestSeq
    ) {
      return { ok: true };
    }
    const errorMessage =
      error instanceof Error
        ? error.message
        : "Failed to load learner profiles.";
    showError(errorMessage);
    return { ok: false, errorMessage };
  }

  if (
    !dataResetEpoch.isCurrent(epoch) ||
    requestSeq !== learnersLoadRequestSeq
  ) {
    return { ok: true };
  }

  if (!response.ok) {
    const errorMessage = await readApiError(response);
    if (
      !dataResetEpoch.isCurrent(epoch) ||
      requestSeq !== learnersLoadRequestSeq
    ) {
      return { ok: true };
    }
    showError(errorMessage);
    return { ok: false, errorMessage };
  }

  const payload = (await response.json()) as { data: LearnerProfile[] };
  if (
    !dataResetEpoch.isCurrent(epoch) ||
    requestSeq !== learnersLoadRequestSeq
  ) {
    return { ok: true };
  }

  learners = payload.data;

  renderEmptyLearnerSelect();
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
  updateOnboardingBanner();

  return { ok: true };
}

learnerSelect.addEventListener("change", () => {
  if (isVoiceBusy || !learnerDataMutationGuard.canMutate("learner_context")) {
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
  const epoch = dataResetEpoch.current;
  const payload = {
    displayName: displayNameInput.value.trim(),
    supportLanguage: supportLanguageInput.value.trim(),
  };

  const isUpdate = activeLearnerId !== null;
  const targetLearnerId = activeLearnerId;
  const preservedPathId = isUpdate ? activeLearningPathId : null;
  let savedLearnerId: string | null = null;

  await learnerDataMutationGuard.runAsync("learner_profile", async () => {
    showError(null);
    showPathNotice(null);

    try {
      const response = await fetch(
        isUpdate ? `/api/learners/${targetLearnerId}` : "/api/learners",
        {
          method: isUpdate ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );

      if (!dataResetEpoch.isCurrent(epoch)) {
        return;
      }

      if (!response.ok) {
        const errorMessage = await readApiError(response);
        if (!dataResetEpoch.isCurrent(epoch)) {
          return;
        }
        showError(errorMessage);
        return;
      }

      const saved = (await response.json()) as {
        data: LearnerProfile | LearnerProfileWithPaths;
      };
      if (!dataResetEpoch.isCurrent(epoch)) {
        return;
      }
      savedLearnerId = saved.data.id;
    } catch (error) {
      if (!dataResetEpoch.isCurrent(epoch)) {
        return;
      }
      showError(
        error instanceof Error
          ? error.message
          : "Failed to save learner profile.",
      );
    }
  });

  if (savedLearnerId && dataResetEpoch.isCurrent(epoch)) {
    await loadLearners(savedLearnerId, preservedPathId);
    const savedMsg = isUpdate
      ? "Saved learner profile."
      : "Created learner profile.";
    showLearnerNotice(savedMsg);
    liveAnnouncer.announce(savedMsg);
  }
});

pathSettingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isVoiceBusy) {
    return;
  }
  const epoch = dataResetEpoch.current;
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

  await learnerDataMutationGuard.runAsync(
    "learning_path_settings",
    async () => {
      showError(null);
      showPathNotice(null);

      try {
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

        if (
          !dataResetEpoch.isCurrent(epoch) ||
          activeLearnerId !== learnerId ||
          activeLearningPathId !== activePath.id
        ) {
          return;
        }

        if (!response.ok) {
          const errorMessage = await readApiError(response);
          if (
            !dataResetEpoch.isCurrent(epoch) ||
            activeLearnerId !== learnerId ||
            activeLearningPathId !== activePath.id
          ) {
            return;
          }
          showError(errorMessage);
          return;
        }

        const { data: updatedPath } = (await response.json()) as {
          data: LearningPath;
        };
        if (
          !dataResetEpoch.isCurrent(epoch) ||
          activeLearnerId !== learnerId ||
          activeLearningPathId !== activePath.id
        ) {
          return;
        }
        learningPaths = replaceLearningPath(learningPaths, updatedPath);
        learningPathsLoader.setPaths(learnerId, learningPaths);
        syncPathUi();
        syncPathUnsavedHint();
        const noticeText = updatedPath.cefrLevel
          ? `Saved ${updatedPath.targetLanguage} settings (${updatedPath.cefrLevel}).`
          : `Saved ${updatedPath.targetLanguage} settings. Choose a CEFR level before starting a session.`;
        showPathNotice(noticeText);
        liveAnnouncer.announce(noticeText);
      } catch (error) {
        if (
          !dataResetEpoch.isCurrent(epoch) ||
          activeLearnerId !== learnerId ||
          activeLearningPathId !== activePath.id
        ) {
          return;
        }
        showError(
          error instanceof Error
            ? error.message
            : "Failed to save learning path settings.",
        );
      }
    },
  );
});

async function startNewVoiceSession(
  sessionContext: {
    learnerId: string;
    learningPathId: string;
    scenario: string;
    model: RealtimeModel;
  },
  sessionTargetLanguage: string,
  startingLearnerName: string,
): Promise<void> {
  if (!learnerDataMutationGuard.canMutate("voice_session_start")) {
    return;
  }

  const epoch = dataResetEpoch.current;
  const attemptId = ++activeVoiceAttempt;
  showSessionPersistenceWarning(null);
  showPracticeCaptureNotice(null);
  setConnectionState("requesting_credentials");

  let provisioned: RealtimeClientSecretResponse | null = null;
  const secretResult = await learnerDataMutationGuard.runAsync(
    "voice_session_start",
    async () => {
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

        if (
          attemptId !== activeVoiceAttempt ||
          !dataResetEpoch.isCurrent(epoch) ||
          !learnerDataMutationGuard.canMutate("voice_session_start")
        ) {
          if (!learnerDataMutationGuard.canMutate("voice_session_start")) {
            setConnectionState("idle");
          }
          return;
        }

        if (!secretResponse.ok) {
          const errorMessage = await readApiError(secretResponse);
          if (
            attemptId !== activeVoiceAttempt ||
            !dataResetEpoch.isCurrent(epoch) ||
            !learnerDataMutationGuard.canMutate("voice_session_start")
          ) {
            if (!learnerDataMutationGuard.canMutate("voice_session_start")) {
              setConnectionState("idle");
            }
            return;
          }
          setConnectionState("error");
          showError(errorMessage);
          return;
        }

        const secretPayload = (await secretResponse.json()) as {
          data: RealtimeClientSecretResponse;
        };
        if (
          attemptId !== activeVoiceAttempt ||
          !dataResetEpoch.isCurrent(epoch) ||
          !learnerDataMutationGuard.canMutate("voice_session_start")
        ) {
          if (!learnerDataMutationGuard.canMutate("voice_session_start")) {
            setConnectionState("idle");
          }
          return;
        }
        provisioned = secretPayload.data;
      } catch (error) {
        if (
          attemptId !== activeVoiceAttempt ||
          !dataResetEpoch.isCurrent(epoch) ||
          !learnerDataMutationGuard.canMutate("voice_session_start")
        ) {
          if (!learnerDataMutationGuard.canMutate("voice_session_start")) {
            setConnectionState("idle");
          }
          return;
        }
        setConnectionState("error");
        showError(
          error instanceof Error
            ? error.message
            : "Failed to request Realtime session credentials.",
        );
      }
    },
  );

  if (!secretResult.executed) {
    setConnectionState("idle");
    return;
  }

  if (
    !provisioned ||
    attemptId !== activeVoiceAttempt ||
    !isVoiceBusy ||
    !dataResetEpoch.isCurrent(epoch) ||
    !learnerDataMutationGuard.canMutate("voice_session_start")
  ) {
    if (!learnerDataMutationGuard.canMutate("voice_session_start")) {
      setConnectionState("idle");
    }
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

  sessionTranscriptCapture.reset();
  lateSessionFinalizer.reset();
  if (sessionFinalizer.getPendingRetry() === null) {
    renderSessionAnalysisStatus(null, null);
  }
  userTranscriptPanel.reset("Listening…");
  tutorTranscriptPanel.reset("Waiting for tutor…");

  try {
    await voiceClient.connect(provisioned, sessionContext.model);
  } catch {
    return;
  }

  if (
    attemptId !== activeVoiceAttempt ||
    !voiceClient.hasActiveSession ||
    !dataResetEpoch.isCurrent(epoch) ||
    !learnerDataMutationGuard.canMutate("voice_session_start")
  ) {
    if (
      voiceClient.hasActiveSession &&
      (!dataResetEpoch.isCurrent(epoch) ||
        !learnerDataMutationGuard.canMutate("voice_session_start"))
    ) {
      voiceClient.disconnect();
    }
    return;
  }

  let createdSession: PracticeSession | null = null;
  await learnerDataMutationGuard.runAsync(
    "practice_session_create",
    async () => {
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

        if (!dataResetEpoch.isCurrent(epoch)) {
          return;
        }
        if (!sessionResponse.ok) {
          showSessionPersistenceWarning(
            "Voice conversation is live, but this session could not be saved to local history. Post-session analysis will not run for this conversation.",
          );
          return;
        }

        const created = (await sessionResponse.json()) as {
          data: PracticeSession;
        };
        if (!dataResetEpoch.isCurrent(epoch)) {
          return;
        }
        createdSession = created.data;
      } catch {
        if (dataResetEpoch.isCurrent(epoch)) {
          showSessionPersistenceWarning(
            "Voice conversation is live, but this session could not be saved to local history. Post-session analysis will not run for this conversation.",
          );
        }
      }
    },
  );

  if (!createdSession || !dataResetEpoch.isCurrent(epoch)) {
    return;
  }

  const persistedSession: PracticeSession = createdSession;
  if (transcriptProvenance === sessionProvenance) {
    sessionProvenance.sessionId = persistedSession.id;
    if (
      !vocabForm.hidden &&
      vocabEditingItemId === null &&
      vocabDraftFromTranscript &&
      vocabDraftSourceSessionId === null
    ) {
      vocabDraftSourceSessionId = persistedSession.id;
    }
  }
  if (attemptId !== activeVoiceAttempt || !voiceClient.hasActiveSession) {
    const pendingLate = lateSessionFinalizer.consume();
    const lateStatus = pendingLate?.status ?? "cancelled";
    const lateSnapshot =
      pendingLate?.transcript ?? sessionTranscriptCapture.snapshot();
    await finalizePracticeSession(
      lateStatus,
      lateSnapshot,
      persistedSession.id,
    );
    return;
  }
  activePracticeSessionId = persistedSession.id;
  sessionHeartbeat.start(persistedSession.id);
  await loadRecentSessionsForActivePath();
}

startBtn.addEventListener("click", async () => {
  showError(null);

  if (
    voiceClient.hasActiveSession ||
    isVoiceBusy ||
    !learnerDataMutationGuard.canMutate("voice_session_start")
  ) {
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
      navigateToWorkspace("settings");
      scrollElementIntoViewSafely(pathSettingsForm, "nearest");
      cefrLevelSelect.focus();
    }
    return;
  }

  const gate = pendingFinalizationStartGuard.requestStart();
  if (gate.action === "confirm_discard") {
    discardPromptFocusReturn.remember(startBtn);
    renderPendingDiscardConfirmation(true);
    syncPendingFinalizationStatusUi();
    return;
  }

  renderPendingDiscardConfirmation(false);
  await startNewVoiceSession(
    captured.context,
    startingPath.targetLanguage,
    startingLearnerName,
  );
});

cancelDiscardPendingSessionBtn.addEventListener("click", () => {
  pendingFinalizationStartGuard.declineDiscard();
  renderPendingDiscardConfirmation(false);
  syncPendingFinalizationStatusUi();
  discardPromptFocusReturn.restore(startBtn);
});

confirmDiscardPendingSessionBtn.addEventListener("click", async () => {
  showError(null);

  if (
    voiceClient.hasActiveSession ||
    isVoiceBusy ||
    !learnerDataMutationGuard.canMutate("pending_finalization_discard")
  ) {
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
      navigateToWorkspace("settings");
      scrollElementIntoViewSafely(pathSettingsForm, "nearest");
      cefrLevelSelect.focus();
    }
    return;
  }

  pendingFinalizationStartGuard.confirmDiscard();
  renderPendingDiscardConfirmation(false);
  syncPendingFinalizationStatusUi();
  await startNewVoiceSession(
    captured.context,
    startingPath.targetLanguage,
    startingLearnerName,
  );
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
    reviewPanelFocusReturn.restore(reviewDueBtn);
    return;
  }

  reviewPanelFocusReturn.remember(reviewDueBtn);
  reviewState = {
    ...reviewState,
    isOpen: true,
    answerRevealed: false,
    error: null,
    notice: null,
    isLoading: true,
  };
  renderReviewPanel();
  closeReviewBtn.focus();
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
  reviewPanelFocusReturn.restore(reviewDueBtn);
});

reviewShowAnswerBtn.addEventListener("click", () => {
  reviewState = revealReviewAnswer(reviewState);
  renderReviewPanel();
  const firstEnabledRating = reviewRatingButtons.find((btn) => !btn.disabled);
  firstEnabledRating?.focus();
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
  if (
    !learnerDataMutationGuard.canMutate("vocabulary_mutation") ||
    !activeLearnerId ||
    !activeLearningPathId
  ) {
    return;
  }
  if (reviewState.isOpen) {
    reviewState = { ...reviewState, isOpen: false, answerRevealed: false };
    renderReviewPanel();
  }
  showVocabError(null);
  showVocabNotice(null);
  vocabPendingDeleteItemId = null;
  vocabDrawerFocusReturn.remember(addVocabBtn);
  openVocabCreateForm({ mountTarget: "vocabulary" });
  renderVocabularyList();
  vocabTermInput.focus();
});

vocabCancelBtn.addEventListener("click", () => {
  closeVocabForm(true);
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
  const epoch = dataResetEpoch.current;
  vocabSearchQuery = vocabSearchInput.value;
  if (vocabSearchTimer !== null) {
    window.clearTimeout(vocabSearchTimer);
  }
  vocabSearchTimer = window.setTimeout(() => {
    vocabSearchTimer = null;
    if (!dataResetEpoch.isCurrent(epoch)) {
      return;
    }
    void loadVocabularyForActivePath();
  }, 150);
});

vocabForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (
    !learnerDataMutationGuard.canMutate("vocabulary_mutation") ||
    isVocabSubmitting
  ) {
    return;
  }
  const epoch = dataResetEpoch.current;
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

  let shouldReloadVocabulary = false;
  await learnerDataMutationGuard.runAsync("vocabulary_mutation", async () => {
    isVocabSubmitting = true;
    vocabSubmitBtn.disabled = true;
    try {
      const response = await fetch(url, {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (
        !dataResetEpoch.isCurrent(epoch) ||
        activeLearnerId !== learnerId ||
        activeLearningPathId !== activePath.id
      ) {
        return;
      }

      if (!response.ok) {
        const errorMessage = await readApiError(response);
        if (
          !dataResetEpoch.isCurrent(epoch) ||
          activeLearnerId !== learnerId ||
          activeLearningPathId !== activePath.id
        ) {
          return;
        }
        showVocabError(errorMessage);
        return;
      }

      const saved = (await response.json()) as { data: VocabularyItem };
      if (
        !dataResetEpoch.isCurrent(epoch) ||
        activeLearnerId !== learnerId ||
        activeLearningPathId !== activePath.id
      ) {
        return;
      }

      const savedFromDrawer =
        vocabFormHost.getCurrentTarget() === "practice_drawer";
      closeVocabForm(true);
      if (!isEdit && vocabStatusView !== "active") {
        vocabStatusView = "active";
        syncVocabularyHeaderAndAvailability();
      }
      const savedMessage = isEdit
        ? `Updated "${saved.data.term}".`
        : `Saved "${saved.data.term}" to ${activePath.targetLanguage} vocabulary.`;
      showVocabNotice(savedMessage);
      if (savedFromDrawer) {
        showPracticeCaptureNotice(savedMessage);
      }
      liveAnnouncer.announce(savedMessage);
      shouldReloadVocabulary = true;
    } catch (error) {
      if (
        !dataResetEpoch.isCurrent(epoch) ||
        activeLearnerId !== learnerId ||
        activeLearningPathId !== activePath.id
      ) {
        return;
      }
      showVocabError(
        error instanceof Error
          ? error.message
          : "Failed to save vocabulary entry.",
      );
    } finally {
      isVocabSubmitting = false;
      vocabSubmitBtn.disabled = learnerDataMutationGuard.isLocked();
    }
  });

  if (
    shouldReloadVocabulary &&
    dataResetEpoch.isCurrent(epoch) &&
    activeLearnerId === learnerId &&
    activeLearningPathId === activePath.id
  ) {
    await Promise.all([
      loadVocabularyForActivePath(),
      loadReviewQueueForActivePath(),
      loadLearningIntelligenceForActivePath(),
    ]);
  }
});

cancelReflectionBtn.addEventListener("click", () => {
  reflectionState = closeSessionSummaryEditor(reflectionState);
  renderSessionReflectionEditor(true);
  reflectionFocusReturn.restore(progressStartPracticeBtn);
});

sessionReflectionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!learnerDataMutationGuard.canMutate("session_summary")) {
    return;
  }
  const epoch = dataResetEpoch.current;
  const started = beginSessionSummarySave(
    reflectionState,
    readReflectionDraftFromInputs(),
  );
  if (!started.allowed) {
    reflectionState = started.nextState;
    renderSessionReflectionEditor(false);
    return;
  }

  await learnerDataMutationGuard.runAsync("session_summary", async () => {
    reflectionState = started.nextState;
    renderSessionReflectionEditor(false);

    try {
      const response = await fetch(started.url, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(started.payload),
      });

      if (!dataResetEpoch.isCurrent(epoch)) {
        return;
      }

      if (!response.ok) {
        const errorMessage = await readApiError(response);
        if (!dataResetEpoch.isCurrent(epoch)) {
          return;
        }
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
      if (!dataResetEpoch.isCurrent(epoch)) {
        return;
      }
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
      if (!dataResetEpoch.isCurrent(epoch)) {
        return;
      }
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
});

interruptBtn.addEventListener("click", () => {
  voiceClient.interrupt();
});

stopBtn.addEventListener("click", () => {
  activeVoiceAttempt += 1;
  const transcriptSnapshot = sessionTranscriptCapture.snapshot();
  if (!activePracticeSessionId) {
    lateSessionFinalizer.record("completed", transcriptSnapshot);
  }
  voiceClient.disconnect();
  void finalizePracticeSession("completed", transcriptSnapshot);
});

retrySessionFinalizeBtn.addEventListener("click", async () => {
  if (
    !learnerDataMutationGuard.canMutate("session_finalization_retry") ||
    isRetryingSessionFinalization
  ) {
    return;
  }
  const epoch = dataResetEpoch.current;
  const pending = sessionFinalizer.getPendingRetry();
  if (!pending) {
    pendingFinalizationStartGuard.dismiss();
    renderPendingDiscardConfirmation();
    renderSessionAnalysisStatus(null, null);
    return;
  }

  pendingFinalizationStartGuard.dismiss();
  renderPendingDiscardConfirmation();
  isRetryingSessionFinalization = true;
  retrySessionFinalizeBtn.disabled = true;
  retrySessionFinalizeBtn.textContent = "Retrying…";

  try {
    const result = await sessionFinalizer.retryPending();

    if (!dataResetEpoch.isCurrent(epoch)) {
      return;
    }

    if (result.outcome === "ignored") {
      syncPendingFinalizationStatusUi();
      return;
    }

    await loadRecentSessionsForActivePath();

    if (!dataResetEpoch.isCurrent(epoch)) {
      return;
    }

    const currentContextKey = buildObservationsContextKey(
      activeLearnerId,
      activeLearningPathId,
    );

    if (result.outcome === "succeeded") {
      pendingFinalizationStartGuard.dismiss();
      renderPendingDiscardConfirmation();
      if (
        pending.contextKey !== null &&
        pending.contextKey !== currentContextKey
      ) {
        renderSessionAnalysisStatus(null, null);
        return;
      }
      sessionAnalysisPoller.track(result.data.analysis, currentContextKey);
      return;
    }

    renderSessionAnalysisStatus(result.message, "finalization_failed");
  } finally {
    isRetryingSessionFinalization = false;
    retrySessionFinalizeBtn.disabled = learnerDataMutationGuard.isLocked();
    retrySessionFinalizeBtn.textContent = "Retry submission";
  }
});

window.addEventListener("beforeunload", () => {
  sessionHeartbeat.stop();
  sessionAnalysisPoller.stop();
  lateSessionFinalizer.reset();
  pendingFinalizationStartGuard.dismiss();
  sessionFinalizer.reset();
  if (voiceClient.hasActiveSession) {
    voiceClient.disconnect();
  }
});

window.addEventListener("pagehide", () => {
  sessionHeartbeat.stop();
  sessionAnalysisPoller.stop();
  lateSessionFinalizer.reset();
  pendingFinalizationStartGuard.dismiss();
  sessionFinalizer.reset();
});

observationCancelBtn.addEventListener("click", () => {
  observationsState = closeObservationForm(observationsState);
  renderObservationsSection(true);
  observationFormFocusReturn.restore(observationsSearchInput);
});

observationsStatusFilter.addEventListener("change", () => {
  observationsState = {
    ...observationsState,
    statusFilter:
      observationsStatusFilter.value as LearningObservationStatusFilter,
    pendingDeleteId: null,
  };
  void loadObservationsForActivePath();
});

observationsKindFilter.addEventListener("change", () => {
  observationsState = {
    ...observationsState,
    kindFilter: observationsKindFilter.value as LearningObservationKindFilter,
    pendingDeleteId: null,
  };
  void loadObservationsForActivePath();
});

observationsSearchInput.addEventListener("input", () => {
  const epoch = dataResetEpoch.current;
  observationsState = {
    ...observationsState,
    searchQuery: observationsSearchInput.value,
    pendingDeleteId: null,
  };
  if (observationsSearchTimer !== null) {
    window.clearTimeout(observationsSearchTimer);
  }
  observationsSearchTimer = window.setTimeout(() => {
    observationsSearchTimer = null;
    if (!dataResetEpoch.isCurrent(epoch)) {
      return;
    }
    void loadObservationsForActivePath();
  }, 180);
});

observationForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!learnerDataMutationGuard.canMutate("observation_mutation")) {
    return;
  }
  const epoch = dataResetEpoch.current;
  const learnerId = activeLearnerId;
  const activePath = getActiveLearningPath();
  if (!learnerId || !activePath) {
    return;
  }

  const started = beginObservationSave(observationsState, {
    title: observationTitleInput.value,
    description: observationDescriptionInput.value,
  });
  if (!started.allowed) {
    observationsState = started.nextState;
    renderObservationForm(false);
    return;
  }

  const url = buildObservationItemUrl(
    learnerId,
    activePath.id,
    started.editingObservationId,
  );

  let shouldReloadObservations = false;
  await learnerDataMutationGuard.runAsync("observation_mutation", async () => {
    observationsState = started.nextState;
    renderObservationForm(false);

    try {
      const response = await fetch(url, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(started.payload),
      });

      if (!dataResetEpoch.isCurrent(epoch)) {
        return;
      }

      if (!response.ok) {
        const errorMessage = await readApiError(response);
        if (!dataResetEpoch.isCurrent(epoch)) {
          return;
        }
        const nextState = applyObservationSaveFailed(
          observationsState,
          errorMessage,
          started.guard,
        );
        if (nextState !== observationsState) {
          observationsState = nextState;
          renderObservationForm(false);
        }
        return;
      }

      const payload = (await response.json()) as { data: LearningObservation };
      if (!dataResetEpoch.isCurrent(epoch)) {
        return;
      }
      const nextState = applyObservationSaved(
        observationsState,
        payload.data,
        started.guard,
      );
      if (nextState !== observationsState) {
        observationsState = nextState;
        renderObservationsSection(true);
        shouldReloadObservations = true;
      }
    } catch (error) {
      if (!dataResetEpoch.isCurrent(epoch)) {
        return;
      }
      const errorMessage =
        error instanceof Error ? error.message : "Failed to save observation.";
      const nextState = applyObservationSaveFailed(
        observationsState,
        errorMessage,
        started.guard,
      );
      if (nextState !== observationsState) {
        observationsState = nextState;
        renderObservationForm(false);
      }
    }
  });

  if (shouldReloadObservations && dataResetEpoch.isCurrent(epoch)) {
    await Promise.all([
      loadObservationsForActivePath(),
      loadLearningIntelligenceForActivePath(),
    ]);
  }
});

closeObservationEvidenceBtn.addEventListener("click", () => {
  observationsState = closeObservationEvidencePanel(observationsState);
  renderObservationsSection(false);
  evidencePanelFocusReturn.restore(observationsSearchInput);
});

exportLocalDataBtn.addEventListener("click", async () => {
  const started = beginLocalDataExport(localDataState);
  localDataState = started.nextState;
  renderLocalDataControls();
  if (!started.allowed) {
    return;
  }

  const outcome = await executeLocalDataExport({
    triggerDownload: triggerBrowserJsonDownload,
  });

  localDataState = outcome.ok
    ? applyLocalDataExportSucceeded(localDataState, outcome.filename)
    : applyLocalDataExportFailed(localDataState, outcome.errorMessage);
  renderLocalDataControls();
  if (outcome.ok) {
    liveAnnouncer.announce(`Exported local learner data to ${outcome.filename}.`);
  }
});

openDeleteAllDataBtn.addEventListener("click", () => {
  const nextState = openDeleteAllDataConfirmation(localDataState, isVoiceBusy);
  if (nextState === localDataState) {
    return;
  }
  deleteDataFocusReturn.remember(openDeleteAllDataBtn);
  localDataState = nextState;
  renderLocalDataControls();
  deleteAllDataConfirmInput.focus();
});

deleteAllDataConfirmInput.addEventListener("input", () => {
  localDataState = updateDeleteAllDataInput(
    localDataState,
    deleteAllDataConfirmInput.value,
  );
  renderLocalDataControls();
});

cancelDeleteAllDataBtn.addEventListener("click", () => {
  localDataState = cancelDeleteAllDataConfirmation(localDataState);
  renderLocalDataControls();
  deleteDataFocusReturn.restore(openDeleteAllDataBtn);
});

confirmDeleteAllDataBtn.addEventListener("click", async () => {
  await executeConfirmedDeleteAllDataFlow({
    getState: () => localDataState,
    setState: (nextState) => {
      localDataState = nextState;
      renderLocalDataControls();
    },
    isVoiceBusy: () => isVoiceBusy,
    mutationGuard: learnerDataMutationGuard,
    resetAllLocalState: () => {
      resetAllLearnerDataInMemory();
    },
    reloadLearners: () => loadLearners(),
  });
});

retryReloadAfterDeleteBtn.addEventListener("click", async () => {
  if (learnerDataMutationGuard.isLocked()) {
    return;
  }
  retryReloadAfterDeleteBtn.disabled = true;
  retryReloadAfterDeleteBtn.textContent = "Refreshing…";
  try {
    const result = await loadLearners();
    if (result.ok) {
      showError(null);
      localDataState = clearDeleteAllDataReloadError(localDataState);
      renderLocalDataControls();
    }
  } finally {
    retryReloadAfterDeleteBtn.disabled = false;
    retryReloadAfterDeleteBtn.textContent = "Retry Refresh";
  }
});

navPracticeBtn.addEventListener("click", () => {
  navigateToWorkspace("practice");
});
navProgressBtn.addEventListener("click", () => {
  navigateToWorkspace("progress");
});
navVocabularyBtn.addEventListener("click", () => {
  navigateToWorkspace("vocabulary");
});
navSettingsBtn.addEventListener("click", () => {
  navigateToWorkspace("settings");
});

returnToPracticeBtn.addEventListener("click", () => {
  navigateToWorkspace("practice");
  if (!stopBtn.disabled) {
    stopBtn.focus();
  }
});

bannerStopBtn.addEventListener("click", () => {
  if (!stopBtn.disabled) {
    stopBtn.click();
  }
});

onboardingSetupBtn.addEventListener("click", () => {
  navigateToWorkspace("settings");
  scrollElementIntoViewSafely(learnerForm, "nearest");
  displayNameInput.focus();
});

practicePathEditBtn.addEventListener("click", () => {
  navigateToWorkspace("settings");
  scrollElementIntoViewSafely(pathSettingsForm, "nearest");
  if (!pathSettingsForm.hidden && !cefrLevelSelect.disabled) {
    cefrLevelSelect.focus();
  } else {
    displayNameInput.focus();
  }
});

progressStartPracticeBtn.addEventListener("click", () => {
  navigateToWorkspace("practice");
  if (!startBtn.disabled) {
    startBtn.focus();
  }
});

practiceFocusActionBtn.addEventListener("click", () => {
  if (practiceFocusCurrentAction) {
    handleRecommendationAction(practiceFocusCurrentAction);
  }
});

practiceFocusViewAllBtn.addEventListener("click", () => {
  navigateToWorkspace("progress");
});

closePracticeVocabDrawerBtn.addEventListener("click", () => {
  closeVocabForm(true);
  showVocabError(null);
});

transcriptViewBothBtn.addEventListener("click", () => {
  workspaceNav.setMobileTranscriptView("both");
});
transcriptViewTutorBtn.addEventListener("click", () => {
  workspaceNav.setMobileTranscriptView("tutor");
});
transcriptViewUserBtn.addEventListener("click", () => {
  workspaceNav.setMobileTranscriptView("user");
});

cefrLevelSelect.addEventListener("change", () => {
  syncPathUnsavedHint();
});
correctionModeSelect.addEventListener("change", () => {
  syncPathUnsavedHint();
});

retryLoadPathsBtn.addEventListener("click", () => {
  if (activeLearnerId) {
    void loadPathsForLearner(activeLearnerId);
  }
});
retryLearningFocusBtn.addEventListener("click", () => {
  void loadLearningIntelligenceForActivePath();
});
retryObservationsBtn.addEventListener("click", () => {
  void loadObservationsForActivePath();
});
retryRecentSessionsBtn.addEventListener("click", () => {
  void loadRecentSessionsForActivePath();
});
retryReviewQueueBtn.addEventListener("click", () => {
  void loadReviewQueueForActivePath();
});
retryVocabBtn.addEventListener("click", () => {
  void loadVocabularyForActivePath();
});

const workspaceEscapeSurfaces: readonly WorkspaceEscapeSurface[] = [
  {
    id: "discard_pending_finalization",
    workspace: WORKSPACE_ESCAPE_SURFACE_OWNERS.discard_pending_finalization,
    isOpen: () => !discardPendingFinalizationPrompt.hidden,
    dismiss: () => {
      cancelDiscardPendingSessionBtn.click();
    },
  },
  {
    id: "practice_vocab_drawer",
    workspace: WORKSPACE_ESCAPE_SURFACE_OWNERS.practice_vocab_drawer,
    isOpen: () => !practiceVocabDrawer.hidden,
    dismiss: () => {
      closePracticeVocabDrawerBtn.click();
    },
  },
  {
    id: "observation_evidence_panel",
    workspace: WORKSPACE_ESCAPE_SURFACE_OWNERS.observation_evidence_panel,
    isOpen: () => !observationEvidencePanel.hidden,
    dismiss: () => {
      closeObservationEvidenceBtn.click();
    },
  },
  {
    id: "observation_form",
    workspace: WORKSPACE_ESCAPE_SURFACE_OWNERS.observation_form,
    isOpen: () => !observationForm.hidden,
    dismiss: () => {
      observationCancelBtn.click();
    },
  },
  {
    id: "session_reflection_form",
    workspace: WORKSPACE_ESCAPE_SURFACE_OWNERS.session_reflection_form,
    isOpen: () => !sessionReflectionForm.hidden,
    dismiss: () => {
      cancelReflectionBtn.click();
    },
  },
  {
    id: "vocabulary_form",
    workspace: WORKSPACE_ESCAPE_SURFACE_OWNERS.vocabulary_form,
    isOpen: () =>
      !vocabForm.hidden && vocabFormHost.getCurrentTarget() === "vocabulary",
    dismiss: () => {
      vocabCancelBtn.click();
    },
  },
  {
    id: "delete_all_data_confirm",
    workspace: WORKSPACE_ESCAPE_SURFACE_OWNERS.delete_all_data_confirm,
    isOpen: () =>
      !deleteAllDataConfirmPanel.hidden && !localDataState.isDeleting,
    dismiss: () => {
      cancelDeleteAllDataBtn.click();
    },
  },
];

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") {
    return;
  }
  const result = dispatchWorkspaceEscape(
    workspaceNav.getActiveWorkspace(),
    workspaceEscapeSurfaces,
  );
  if (result.handled) {
    event.preventDefault();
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

renderWorkspaceNavigationUi();
updateOnboardingBanner();
renderLocalDataControls();
void checkApiHealth();
void loadLearners();
