import {
  DATA_EXPORT_FORMAT,
  DATA_EXPORT_FORMAT_VERSION,
  type DeleteAllLocalDataResponse,
  type ExportedLearningObservation,
  type ExportedLearningObservationEvidence,
  type ExportedPracticeSession,
  type LearnerLevel,
  type LearnerProfile,
  type LearningObservationKind,
  type LearningObservationStatus,
  type LearningPath,
  type LocalDataExport,
  type PracticeSessionEndReason,
  type PracticeSessionStatus,
  type PracticeSessionSummary,
  type SupportedCorrectionMode,
  type VocabularyItem,
  type VocabularyPartOfSpeech,
  type VocabularyReviewCardState,
  type VocabularyReviewEvent,
  type VocabularyReviewRating,
  type VocabularyReviewState,
  type VocabularyStatus,
} from "@mypersonaltutor/shared";
import { ConflictError } from "../../plugins/error-handler.js";
import type { SqliteDatabase } from "../connection.js";

interface LearnerProfileRow {
  id: string;
  display_name: string;
  support_language: string;
  created_at: string;
  updated_at: string;
}

interface LearningPathRow {
  id: string;
  learner_id: string;
  target_language: string;
  cefr_level: LearnerLevel | null;
  correction_mode: SupportedCorrectionMode;
  created_at: string;
  updated_at: string;
}

interface PracticeSessionExportRow {
  id: string;
  learner_id: string;
  learning_path_id: string;
  topic: string;
  status: PracticeSessionStatus;
  end_reason: PracticeSessionEndReason | null;
  target_language: string;
  support_language: string;
  cefr_level: LearnerLevel;
  correction_mode: SupportedCorrectionMode;
  summary_notes: string | null;
  started_at: string;
  ended_at: string | null;
  last_activity_at: string | null;
  created_at: string;
  updated_at: string;
}

interface PracticeSessionSummaryRow {
  session_id: string;
  summary: string;
  strengths: string;
  corrections: string;
  next_session_focus: string;
  created_at: string;
  updated_at: string;
}

interface VocabularyItemRow {
  id: string;
  learning_path_id: string;
  term: string;
  normalized_term: string;
  meaning: string;
  part_of_speech: VocabularyPartOfSpeech | null;
  example_sentence: string | null;
  example_translation: string | null;
  notes: string | null;
  source_session_id: string | null;
  status: VocabularyStatus;
  created_at: string;
  updated_at: string;
}

interface VocabularyReviewStateRow {
  vocabulary_item_id: string;
  card_state: VocabularyReviewCardState;
  ease_factor: number;
  interval_days: number;
  repetitions: number;
  lapses: number;
  due_at: string;
  last_reviewed_at: string | null;
  updated_at: string;
}

interface VocabularyReviewEventRow {
  id: string;
  vocabulary_item_id: string;
  rating: VocabularyReviewRating;
  reviewed_at: string;
  due_at_before: string;
  due_at_after: string;
  card_state_before: VocabularyReviewCardState;
  card_state_after: VocabularyReviewCardState;
  interval_days_before: number;
  interval_days_after: number;
  ease_factor_before: number;
  ease_factor_after: number;
  repetitions_before: number;
  repetitions_after: number;
  lapses_before: number;
  lapses_after: number;
}

interface LearningObservationExportRow {
  id: string;
  learning_path_id: string;
  kind: LearningObservationKind;
  title: string;
  description: string;
  status: LearningObservationStatus;
  created_at: string;
  updated_at: string;
}

interface LearningObservationEvidenceExportRow {
  observation_id: string;
  session_id: string;
  learning_path_id: string;
  note: string;
  observed_at: string;
}

/**
 * SQLite persistence repository for Milestone 04B.4 local data controls:
 * atomic versioned JSON export of persistent learner-owned records (excluding
 * operational analysis jobs and temporary transcript payloads) and explicit
 * transactional full-data deletion via schema foreign-key cascades.
 */
export class LocalDataRepository {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly nowProvider: () => Date = () => new Date(),
  ) {}

  exportAllLearnerData(): LocalDataExport {
    return this.db.transaction(() => {
      const exportedAt = this.nowProvider().toISOString();

      const learners: LearnerProfile[] = (
        this.db
          .prepare(
            `SELECT id, display_name, support_language, created_at, updated_at
             FROM learner_profiles
             ORDER BY created_at ASC, id ASC`,
          )
          .all() as LearnerProfileRow[]
      ).map((row) => ({
        id: row.id,
        displayName: row.display_name,
        supportLanguage: row.support_language,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));

      const learningPaths: LearningPath[] = (
        this.db
          .prepare(
            `SELECT id, learner_id, target_language, cefr_level,
                    correction_mode, created_at, updated_at
             FROM learning_paths
             ORDER BY created_at ASC, id ASC`,
          )
          .all() as LearningPathRow[]
      ).map((row) => ({
        id: row.id,
        learnerId: row.learner_id,
        targetLanguage: row.target_language,
        cefrLevel: row.cefr_level,
        correctionMode: row.correction_mode,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));

      const practiceSessions: ExportedPracticeSession[] = (
        this.db
          .prepare(
            `SELECT id, learner_id, learning_path_id, topic, status,
                    end_reason, target_language, support_language, cefr_level,
                    correction_mode, summary_notes, started_at, ended_at,
                    last_activity_at, created_at, updated_at
             FROM practice_sessions
             ORDER BY started_at ASC, created_at ASC, id ASC`,
          )
          .all() as PracticeSessionExportRow[]
      ).map((row) => ({
        id: row.id,
        learnerId: row.learner_id,
        learningPathId: row.learning_path_id,
        topic: row.topic,
        status: row.status,
        endReason: row.end_reason,
        targetLanguage: row.target_language,
        supportLanguage: row.support_language,
        cefrLevel: row.cefr_level,
        correctionMode: row.correction_mode,
        summaryNotes: row.summary_notes,
        startedAt: row.started_at,
        endedAt: row.ended_at,
        lastActivityAt: row.last_activity_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));

      const sessionSummaries: PracticeSessionSummary[] = (
        this.db
          .prepare(
            `SELECT session_id, summary, strengths, corrections,
                    next_session_focus, created_at, updated_at
             FROM practice_session_summaries
             ORDER BY created_at ASC, session_id ASC`,
          )
          .all() as PracticeSessionSummaryRow[]
      ).map((row) => ({
        sessionId: row.session_id,
        summary: row.summary,
        strengths: row.strengths,
        corrections: row.corrections,
        nextSessionFocus: row.next_session_focus,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));

      const vocabularyItems: VocabularyItem[] = (
        this.db
          .prepare(
            `SELECT id, learning_path_id, term, normalized_term, meaning,
                    part_of_speech, example_sentence, example_translation,
                    notes, source_session_id, status, created_at, updated_at
             FROM vocabulary_items
             ORDER BY created_at ASC, id ASC`,
          )
          .all() as VocabularyItemRow[]
      ).map((row) => ({
        id: row.id,
        learningPathId: row.learning_path_id,
        term: row.term,
        normalizedTerm: row.normalized_term,
        meaning: row.meaning,
        partOfSpeech: row.part_of_speech,
        exampleSentence: row.example_sentence,
        exampleTranslation: row.example_translation,
        notes: row.notes,
        sourceSessionId: row.source_session_id,
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));

      const vocabularyReviewStates: VocabularyReviewState[] = (
        this.db
          .prepare(
            `SELECT vocabulary_item_id, card_state, ease_factor, interval_days,
                    repetitions, lapses, due_at, last_reviewed_at, updated_at
             FROM vocabulary_review_states
             ORDER BY updated_at ASC, vocabulary_item_id ASC`,
          )
          .all() as VocabularyReviewStateRow[]
      ).map((row) => ({
        vocabularyItemId: row.vocabulary_item_id,
        cardState: row.card_state,
        easeFactor: row.ease_factor,
        intervalDays: row.interval_days,
        repetitions: row.repetitions,
        lapses: row.lapses,
        dueAt: row.due_at,
        lastReviewedAt: row.last_reviewed_at,
        updatedAt: row.updated_at,
      }));

      const vocabularyReviewEvents: VocabularyReviewEvent[] = (
        this.db
          .prepare(
            `SELECT id, vocabulary_item_id, rating, reviewed_at,
                    due_at_before, due_at_after,
                    card_state_before, card_state_after,
                    interval_days_before, interval_days_after,
                    ease_factor_before, ease_factor_after,
                    repetitions_before, repetitions_after,
                    lapses_before, lapses_after
             FROM vocabulary_review_events
             ORDER BY reviewed_at ASC, id ASC`,
          )
          .all() as VocabularyReviewEventRow[]
      ).map((row) => ({
        id: row.id,
        vocabularyItemId: row.vocabulary_item_id,
        rating: row.rating,
        reviewedAt: row.reviewed_at,
        dueAtBefore: row.due_at_before,
        dueAtAfter: row.due_at_after,
        cardStateBefore: row.card_state_before,
        cardStateAfter: row.card_state_after,
        intervalDaysBefore: row.interval_days_before,
        intervalDaysAfter: row.interval_days_after,
        easeFactorBefore: row.ease_factor_before,
        easeFactorAfter: row.ease_factor_after,
        repetitionsBefore: row.repetitions_before,
        repetitionsAfter: row.repetitions_after,
        lapsesBefore: row.lapses_before,
        lapsesAfter: row.lapses_after,
      }));

      const learningObservations: ExportedLearningObservation[] = (
        this.db
          .prepare(
            `SELECT id, learning_path_id, kind, title, description,
                    status, created_at, updated_at
             FROM learning_observations
             ORDER BY created_at ASC, id ASC`,
          )
          .all() as LearningObservationExportRow[]
      ).map((row) => ({
        id: row.id,
        learningPathId: row.learning_path_id,
        kind: row.kind,
        title: row.title,
        description: row.description,
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));

      const learningObservationEvidence: ExportedLearningObservationEvidence[] =
        (
          this.db
            .prepare(
              `SELECT observation_id, session_id, learning_path_id, note, observed_at
               FROM learning_observation_evidence
               ORDER BY observed_at ASC, observation_id ASC, session_id ASC`,
            )
            .all() as LearningObservationEvidenceExportRow[]
        ).map((row) => ({
          observationId: row.observation_id,
          sessionId: row.session_id,
          learningPathId: row.learning_path_id,
          note: row.note,
          observedAt: row.observed_at,
        }));

      return {
        format: DATA_EXPORT_FORMAT,
        formatVersion: DATA_EXPORT_FORMAT_VERSION,
        exportedAt,
        data: {
          learners,
          learningPaths,
          practiceSessions,
          sessionSummaries,
          vocabularyItems,
          vocabularyReviewStates,
          vocabularyReviewEvents,
          learningObservations,
          learningObservationEvidence,
        },
      };
    })();
  }

  deleteAllLearnerData(): DeleteAllLocalDataResponse {
    this.db.pragma("foreign_keys = ON");
    return this.db.transaction(() => {
      const activeRow = this.db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM practice_sessions
           WHERE status = 'active'`,
        )
        .get() as { count: number };

      if (activeRow.count > 0) {
        throw new ConflictError(
          "Cannot delete all local data while an active practice session is in progress. Please end active practice sessions first.",
        );
      }

      const result = this.db.prepare("DELETE FROM learner_profiles").run();

      return {
        deletedLearnerCount: Number(result.changes),
        deletedAt: this.nowProvider().toISOString(),
      };
    })();
  }
}
