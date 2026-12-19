import type {
  LearnerLevel,
  LearningObservationKind,
  LearningObservationStatus,
  SessionTranscriptMessage,
  SupportedCorrectionMode,
} from "@mypersonaltutor/shared";

export interface ExistingPathObservationSummary {
  id: string;
  kind: LearningObservationKind;
  title: string;
  description: string;
  status: LearningObservationStatus;
}

export interface LearningAnalysisInput {
  sessionTopic: string;
  targetLanguage: string;
  supportLanguage: string;
  cefrLevel: LearnerLevel;
  correctionMode: SupportedCorrectionMode;
  transcript: readonly SessionTranscriptMessage[];
  existingObservations: readonly ExistingPathObservationSummary[];
}

export interface ProposedNewObservation {
  kind: LearningObservationKind;
  title: string;
  description: string;
  evidenceNote: string;
}

export interface ProposedExistingObservationEvidence {
  observationId: string;
  evidenceNote: string;
}

export interface LearningAnalysisProposal {
  newObservations: ProposedNewObservation[];
  evidenceForExistingObservations: ProposedExistingObservationEvidence[];
}

export type LearningAnalysisErrorCode =
  | "MISSING_API_KEY"
  | "UPSTREAM_TIMEOUT"
  | "UPSTREAM_NETWORK_ERROR"
  | "UPSTREAM_AUTH_ERROR"
  | "UPSTREAM_RATE_LIMIT"
  | "UPSTREAM_SERVER_ERROR"
  | "UPSTREAM_BAD_REQUEST"
  | "UPSTREAM_INVALID_RESPONSE"
  | "INVALID_PROPOSAL"
  | "PAYLOAD_EXPIRED"
  | "MAX_ATTEMPTS_EXCEEDED";

/** Typed error for learning analysis provider failures with retryability metadata. */
export class LearningAnalysisProviderError extends Error {
  readonly code: LearningAnalysisErrorCode;
  readonly retryable: boolean;
  readonly statusCode?: number | undefined;

  constructor(
    code: LearningAnalysisErrorCode,
    message: string,
    retryable: boolean,
    statusCode?: number,
  ) {
    super(message);
    this.name = "LearningAnalysisProviderError";
    this.code = code;
    this.retryable = retryable;
    this.statusCode = statusCode;
  }
}

export interface LearningAnalysisProvider {
  analyzeSession(
    input: LearningAnalysisInput,
  ): Promise<LearningAnalysisProposal>;
}
