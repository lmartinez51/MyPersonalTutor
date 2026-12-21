/** Shared contracts for the MyPersonalTutor API and browser client. */
export type LearnerLevel = "A1" | "A2" | "B1" | "B2" | "C1";

export type SupportedCorrectionMode =
  | "after-every-reply"
  | "important-mistakes-only"
  | "end-of-session";

export type PracticeSessionStatus =
  | "planned"
  | "active"
  | "completed"
  | "cancelled";

export const PRACTICE_SESSION_END_REASONS = [
  "normal_completion",
  "unexpected_disconnect",
  "stale_recovery",
] as const;

export type PracticeSessionEndReason =
  (typeof PRACTICE_SESSION_END_REASONS)[number];

export type RealtimeModel = "gpt-realtime-2.1" | "gpt-realtime-2.1-mini";

export const INITIAL_LEARNING_PATH_LANGUAGES = [
  "English",
  "Portuguese",
] as const;

export interface CreateRealtimeClientSecretRequest {
  learnerId: string;
  learningPathId: string;
  scenario?: string;
  model?: RealtimeModel;
}

export interface RealtimeClientSecretResponse {
  clientSecret: string;
  expiresAt: number;
  model: RealtimeModel;
  session: {
    learnerId: string;
    learningPathId: string;
    targetLanguage: string;
    supportLanguage: string;
    cefrLevel: LearnerLevel;
    correctionMode: SupportedCorrectionMode;
    scenario: string | null;
    transcriptionModel: string;
    instructionsVersion: string;
    instructions: string;
  };
}

export interface HealthResponse {
  status: "ok";
  service: string;
  version: string;
}

export interface ReadinessResponse {
  status: "ready" | "not_ready";
  service: string;
  version: string;
  checks: {
    database: "ok" | "unavailable";
    migrationsApplied?: number;
  };
}

export interface ApiErrorDetail {
  field: string;
  message: string;
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    requestId?: string;
    details?: ApiErrorDetail[];
  };
}

export interface LearnerProfile {
  id: string;
  displayName: string;
  supportLanguage: string;
  createdAt: string;
  updatedAt: string;
}

export interface LearningPath {
  id: string;
  learnerId: string;
  targetLanguage: string;
  cefrLevel: LearnerLevel | null;
  correctionMode: SupportedCorrectionMode;
  createdAt: string;
  updatedAt: string;
}

export interface LearnerProfileWithPaths extends LearnerProfile {
  learningPaths: LearningPath[];
}

export interface PracticeSession {
  id: string;
  learnerId: string;
  learningPathId: string;
  topic: string;
  status: PracticeSessionStatus;
  endReason: PracticeSessionEndReason | null;
  targetLanguage: string;
  supportLanguage: string;
  cefrLevel: LearnerLevel;
  correctionMode: SupportedCorrectionMode;
  summaryNotes: string | null;
  startedAt: string;
  endedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PracticeSessionHeartbeatResponse {
  id: string;
  status: PracticeSessionStatus;
  lastActivityAt: string;
}

export interface PracticeSessionSummary {
  sessionId: string;
  summary: string;
  strengths: string;
  corrections: string;
  nextSessionFocus: string;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertPracticeSessionSummaryRequest {
  summary: string;
  strengths?: string | undefined;
  corrections?: string | undefined;
  nextSessionFocus?: string | undefined;
}

export const LEARNING_OBSERVATION_KINDS = [
  "recurring_error",
  "demonstrated_strength",
  "learning_strategy",
] as const;

export type LearningObservationKind =
  (typeof LEARNING_OBSERVATION_KINDS)[number];

export type LearningObservationKindFilter = LearningObservationKind | "all";

export const LEARNING_OBSERVATION_STATUSES = [
  "active",
  "resolved",
  "archived",
] as const;

export type LearningObservationStatus =
  (typeof LEARNING_OBSERVATION_STATUSES)[number];

export type LearningObservationStatusFilter =
  | LearningObservationStatus
  | "all";

export interface LearningObservation {
  id: string;
  learningPathId: string;
  kind: LearningObservationKind;
  title: string;
  description: string;
  status: LearningObservationStatus;
  evidenceCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface LearningObservationEvidenceSession {
  id: string;
  topic: string;
  status: PracticeSessionStatus;
  endReason: PracticeSessionEndReason | null;
  startedAt: string;
}

export interface LearningObservationEvidence {
  observationId: string;
  sessionId: string;
  learningPathId: string;
  note: string;
  observedAt: string;
  session: LearningObservationEvidenceSession;
}

export interface CreateLearningObservationRequest {
  kind: LearningObservationKind;
  title: string;
  description: string;
}

export interface UpdateLearningObservationRequest {
  title?: string | undefined;
  description?: string | undefined;
  status?: LearningObservationStatus | undefined;
}

export type SessionTranscriptRole = "user" | "assistant";

export interface SessionTranscriptMessage {
  role: SessionTranscriptRole;
  text: string;
}

export const SESSION_LEARNING_ANALYSIS_STATUSES = [
  "queued",
  "processing",
  "completed",
  "failed",
  "skipped",
] as const;

export type SessionLearningAnalysisStatus =
  (typeof SESSION_LEARNING_ANALYSIS_STATUSES)[number];

export interface SessionLearningAnalysisJob {
  sessionId: string;
  learningPathId: string;
  status: SessionLearningAnalysisStatus;
  attemptCount: number;
  errorCode: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  expiresAt: string;
}

export interface FinalizePracticeSessionRequest {
  status: "completed" | "cancelled";
  transcript?: SessionTranscriptMessage[] | undefined;
}

export interface FinalizePracticeSessionResponse {
  session: PracticeSession;
  analysis: SessionLearningAnalysisJob;
}

export type VocabularyStatus = "active" | "archived";

export type VocabularyStatusFilter = VocabularyStatus | "all";

export const VOCABULARY_PARTS_OF_SPEECH = [
  "noun",
  "verb",
  "adjective",
  "adverb",
  "pronoun",
  "determiner",
  "preposition",
  "conjunction",
  "interjection",
  "phrase",
  "other",
] as const;

export type VocabularyPartOfSpeech =
  (typeof VOCABULARY_PARTS_OF_SPEECH)[number];

export interface VocabularyItem {
  id: string;
  learningPathId: string;
  term: string;
  normalizedTerm: string;
  meaning: string;
  partOfSpeech: VocabularyPartOfSpeech | null;
  exampleSentence: string | null;
  exampleTranslation: string | null;
  notes: string | null;
  sourceSessionId: string | null;
  status: VocabularyStatus;
  createdAt: string;
  updatedAt: string;
}

export interface CreateVocabularyItemRequest {
  term: string;
  meaning: string;
  partOfSpeech?: VocabularyPartOfSpeech | null | undefined;
  exampleSentence?: string | null | undefined;
  exampleTranslation?: string | null | undefined;
  notes?: string | null | undefined;
  sourceSessionId?: string | null | undefined;
}

export interface UpdateVocabularyItemRequest {
  term?: string | undefined;
  meaning?: string | undefined;
  partOfSpeech?: VocabularyPartOfSpeech | null | undefined;
  exampleSentence?: string | null | undefined;
  exampleTranslation?: string | null | undefined;
  notes?: string | null | undefined;
  status?: VocabularyStatus | undefined;
}

export const VOCABULARY_REVIEW_RATINGS = [
  "again",
  "hard",
  "good",
  "easy",
] as const;

export type VocabularyReviewRating =
  (typeof VOCABULARY_REVIEW_RATINGS)[number];

export const VOCABULARY_REVIEW_CARD_STATES = [
  "new",
  "learning",
  "review",
  "relearning",
] as const;

export type VocabularyReviewCardState =
  (typeof VOCABULARY_REVIEW_CARD_STATES)[number];

export interface VocabularyReviewState {
  vocabularyItemId: string;
  cardState: VocabularyReviewCardState;
  easeFactor: number;
  intervalDays: number;
  repetitions: number;
  lapses: number;
  dueAt: string;
  lastReviewedAt: string | null;
  updatedAt: string;
}

export interface VocabularyReviewEvent {
  id: string;
  vocabularyItemId: string;
  rating: VocabularyReviewRating;
  reviewedAt: string;
  dueAtBefore: string;
  dueAtAfter: string;
  cardStateBefore: VocabularyReviewCardState;
  cardStateAfter: VocabularyReviewCardState;
  intervalDaysBefore: number;
  intervalDaysAfter: number;
  easeFactorBefore: number;
  easeFactorAfter: number;
  repetitionsBefore: number;
  repetitionsAfter: number;
  lapsesBefore: number;
  lapsesAfter: number;
}

export interface VocabularyReviewQueueItem {
  item: VocabularyItem;
  reviewState: VocabularyReviewState;
}

export interface VocabularyReviewQueueResponse {
  items: VocabularyReviewQueueItem[];
  dueCount: number;
  asOf: string;
}

export interface SubmitVocabularyReviewRequest {
  rating: VocabularyReviewRating;
}

export interface SubmitVocabularyReviewResponse {
  reviewState: VocabularyReviewState;
  event: VocabularyReviewEvent;
}

export const DATA_EXPORT_FORMAT = "mypersonaltutor-data-export" as const;
export const DATA_EXPORT_FORMAT_VERSION = 1 as const;
export const DELETE_ALL_DATA_CONFIRMATION_TEXT = "DELETE ALL DATA" as const;

export interface ExportedPracticeSession extends PracticeSession {
  lastActivityAt: string | null;
}

export interface ExportedLearningObservation {
  id: string;
  learningPathId: string;
  kind: LearningObservationKind;
  title: string;
  description: string;
  status: LearningObservationStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ExportedLearningObservationEvidence {
  observationId: string;
  sessionId: string;
  learningPathId: string;
  note: string;
  observedAt: string;
}

export interface LocalDataExportPayload {
  learners: LearnerProfile[];
  learningPaths: LearningPath[];
  practiceSessions: ExportedPracticeSession[];
  sessionSummaries: PracticeSessionSummary[];
  vocabularyItems: VocabularyItem[];
  vocabularyReviewStates: VocabularyReviewState[];
  vocabularyReviewEvents: VocabularyReviewEvent[];
  learningObservations: ExportedLearningObservation[];
  learningObservationEvidence: ExportedLearningObservationEvidence[];
}

export interface LocalDataExport {
  format: typeof DATA_EXPORT_FORMAT;
  formatVersion: typeof DATA_EXPORT_FORMAT_VERSION;
  exportedAt: string;
  data: LocalDataExportPayload;
}

export interface DeleteAllLocalDataRequest {
  confirmationText: typeof DELETE_ALL_DATA_CONFIRMATION_TEXT;
}

export interface DeleteAllLocalDataResponse {
  deletedLearnerCount: number;
  deletedAt: string;
}

export const LEARNING_INTELLIGENCE_WINDOW_DAYS = 30 as const;

export const LEARNING_RECOMMENDATION_KINDS = [
  "recurring_error_practice",
  "vocabulary_recall",
  "strength_extension",
] as const;

export type LearningRecommendationKind =
  (typeof LEARNING_RECOMMENDATION_KINDS)[number];

export interface LearningIntelligenceObservationSummary {
  id: string;
  kind: LearningObservationKind;
  title: string;
  description: string;
  evidenceCount: number;
  updatedAt: string;
}

export interface LearningIntelligenceObservationsByKind {
  recurringErrors: LearningIntelligenceObservationSummary[];
  demonstratedStrengths: LearningIntelligenceObservationSummary[];
  learningStrategies: LearningIntelligenceObservationSummary[];
}

export interface LearningIntelligenceCardStateCounts {
  new: number;
  learning: number;
  review: number;
  relearning: number;
}

export interface LearningIntelligenceRecentReviews {
  windowDays: number;
  total: number;
  ratings: Record<VocabularyReviewRating, number>;
  difficultCount: number;
  difficultRatio: number | null;
}

export interface LearningIntelligenceVocabularyMetrics {
  activeCount: number;
  dueCount: number;
  cardStates: LearningIntelligenceCardStateCounts;
  recentReviews: LearningIntelligenceRecentReviews;
}

export interface LearningIntelligenceDueVocabularyItem {
  id: string;
  term: string;
  meaning: string;
  partOfSpeech: VocabularyPartOfSpeech | null;
  cardState: VocabularyReviewCardState;
  lapses: number;
  recentDifficultCount: number;
  dueAt: string;
}

export interface LearningPracticeRecommendation {
  id: string;
  kind: LearningRecommendationKind;
  title: string;
  rationale: string;
}

export interface LearningIntelligenceSnapshot {
  learnerId: string;
  learningPathId: string;
  targetLanguage: string;
  generatedAt: string;
  vocabulary: LearningIntelligenceVocabularyMetrics;
  dueVocabularySample: LearningIntelligenceDueVocabularyItem[];
  observations: LearningIntelligenceObservationsByKind;
  recommendations: LearningPracticeRecommendation[];
}
