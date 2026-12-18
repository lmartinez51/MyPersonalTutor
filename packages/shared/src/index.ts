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
