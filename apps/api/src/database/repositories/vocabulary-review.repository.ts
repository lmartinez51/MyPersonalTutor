import { randomUUID } from "node:crypto";
import type {
  SubmitVocabularyReviewResponse,
  VocabularyItem,
  VocabularyPartOfSpeech,
  VocabularyReviewCardState,
  VocabularyReviewEvent,
  VocabularyReviewQueueItem,
  VocabularyReviewQueueResponse,
  VocabularyReviewRating,
  VocabularyReviewState,
  VocabularyStatus,
} from "@mypersonaltutor/shared";
import {
  AppError,
  ConflictError,
  NotFoundError,
} from "../../plugins/error-handler.js";
import { scheduleNextReview } from "../../modules/reviews/scheduler.js";
import type { SqliteDatabase } from "../connection.js";

interface ReviewStateRow {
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

interface ReviewEventRow {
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

interface JoinedQueueRow {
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
  rs_vocabulary_item_id: string;
  rs_card_state: VocabularyReviewCardState;
  rs_ease_factor: number;
  rs_interval_days: number;
  rs_repetitions: number;
  rs_lapses: number;
  rs_due_at: string;
  rs_last_reviewed_at: string | null;
  rs_updated_at: string;
}

function mapReviewStateRow(row: ReviewStateRow): VocabularyReviewState {
  return {
    vocabularyItemId: row.vocabulary_item_id,
    cardState: row.card_state,
    easeFactor: row.ease_factor,
    intervalDays: row.interval_days,
    repetitions: row.repetitions,
    lapses: row.lapses,
    dueAt: row.due_at,
    lastReviewedAt: row.last_reviewed_at,
    updatedAt: row.updated_at,
  };
}

function mapReviewEventRow(row: ReviewEventRow): VocabularyReviewEvent {
  return {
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
  };
}

function mapJoinedQueueRow(row: JoinedQueueRow): VocabularyReviewQueueItem {
  const item: VocabularyItem = {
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
  };

  const reviewState: VocabularyReviewState = {
    vocabularyItemId: row.rs_vocabulary_item_id,
    cardState: row.rs_card_state,
    easeFactor: row.rs_ease_factor,
    intervalDays: row.rs_interval_days,
    repetitions: row.rs_repetitions,
    lapses: row.rs_lapses,
    dueAt: row.rs_due_at,
    lastReviewedAt: row.rs_last_reviewed_at,
    updatedAt: row.rs_updated_at,
  };

  return { item, reviewState };
}

/** SQLite persistence repository for spaced-repetition review state, due queues, and immutable review history. */
export class VocabularyReviewRepository {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly nowProvider: () => Date = () => new Date(),
  ) {}

  findStateForPath(
    learningPathId: string,
    itemId: string,
  ): VocabularyReviewState | null {
    const row = this.db
      .prepare(
        `SELECT rs.vocabulary_item_id, rs.card_state, rs.ease_factor,
                rs.interval_days, rs.repetitions, rs.lapses,
                rs.due_at, rs.last_reviewed_at, rs.updated_at
         FROM vocabulary_review_states rs
         INNER JOIN vocabulary_items vi ON vi.id = rs.vocabulary_item_id
         WHERE vi.id = ? AND vi.learning_path_id = ?`,
      )
      .get(itemId, learningPathId) as ReviewStateRow | undefined;

    return row ? mapReviewStateRow(row) : null;
  }

  countDueByPath(learningPathId: string, asOf?: Date): number {
    const asOfIso = (asOf ?? this.nowProvider()).toISOString();
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS due_count
         FROM vocabulary_items vi
         INNER JOIN vocabulary_review_states rs ON rs.vocabulary_item_id = vi.id
         WHERE vi.learning_path_id = ?
           AND vi.status = 'active'
           AND rs.due_at <= ?`,
      )
      .get(learningPathId, asOfIso) as { due_count: number };

    return row.due_count;
  }

  getDueQueueByPath(
    learningPathId: string,
    options?: { limit?: number | undefined; asOf?: Date | undefined },
  ): VocabularyReviewQueueResponse {
    const limit = options?.limit ?? 20;
    const asOfIso = (options?.asOf ?? this.nowProvider()).toISOString();

    const readQueue = this.db.transaction(() => {
      const countRow = this.db
        .prepare(
          `SELECT COUNT(*) AS due_count
           FROM vocabulary_items vi
           INNER JOIN vocabulary_review_states rs ON rs.vocabulary_item_id = vi.id
           WHERE vi.learning_path_id = ?
             AND vi.status = 'active'
             AND rs.due_at <= ?`,
        )
        .get(learningPathId, asOfIso) as { due_count: number };

      const rows = this.db
        .prepare(
          `SELECT
             vi.id, vi.learning_path_id, vi.term, vi.normalized_term,
             vi.meaning, vi.part_of_speech, vi.example_sentence,
             vi.example_translation, vi.notes, vi.source_session_id,
             vi.status, vi.created_at, vi.updated_at,
             rs.vocabulary_item_id AS rs_vocabulary_item_id,
             rs.card_state AS rs_card_state,
             rs.ease_factor AS rs_ease_factor,
             rs.interval_days AS rs_interval_days,
             rs.repetitions AS rs_repetitions,
             rs.lapses AS rs_lapses,
             rs.due_at AS rs_due_at,
             rs.last_reviewed_at AS rs_last_reviewed_at,
             rs.updated_at AS rs_updated_at
           FROM vocabulary_items vi
           INNER JOIN vocabulary_review_states rs ON rs.vocabulary_item_id = vi.id
           WHERE vi.learning_path_id = ?
             AND vi.status = 'active'
             AND rs.due_at <= ?
           ORDER BY rs.due_at ASC, vi.normalized_term ASC, vi.id ASC
           LIMIT ?`,
        )
        .all(learningPathId, asOfIso, limit) as JoinedQueueRow[];

      return {
        items: rows.map(mapJoinedQueueRow),
        dueCount: countRow.due_count,
        asOf: asOfIso,
      };
    });

    return readQueue();
  }

  submitReviewForPath(
    learningPathId: string,
    itemId: string,
    rating: VocabularyReviewRating,
  ): SubmitVocabularyReviewResponse {
    const recordReview = this.db.transaction(() => {
      const itemRow = this.db
        .prepare(
          `SELECT id, status
           FROM vocabulary_items
           WHERE id = ? AND learning_path_id = ?`,
        )
        .get(itemId, learningPathId) as
        | { id: string; status: VocabularyStatus }
        | undefined;

      if (!itemRow) {
        throw new NotFoundError(
          `Vocabulary item ${itemId} was not found in learning path ${learningPathId}`,
        );
      }

      if (itemRow.status === "archived") {
        throw new ConflictError(
          "Archived vocabulary entries cannot be reviewed. Restore the entry to Active before reviewing it.",
        );
      }

      const stateRow = this.db
        .prepare(
          `SELECT vocabulary_item_id, card_state, ease_factor, interval_days,
                  repetitions, lapses, due_at, last_reviewed_at, updated_at
           FROM vocabulary_review_states
           WHERE vocabulary_item_id = ?`,
        )
        .get(itemId) as ReviewStateRow | undefined;

      if (!stateRow) {
        throw new AppError(
          500,
          "INTERNAL_ERROR",
          `Review state invariant violated for vocabulary item ${itemId}`,
        );
      }

      const currentState = mapReviewStateRow(stateRow);
      const now = this.nowProvider();
      const dueAtMs = Date.parse(currentState.dueAt);
      const nowMs = now.getTime();
      if (Number.isNaN(dueAtMs) || Number.isNaN(nowMs)) {
        throw new AppError(
          500,
          "INTERNAL_ERROR",
          `Invalid review schedule timestamp for vocabulary item ${itemId}`,
        );
      }

      if (dueAtMs > nowMs) {
        throw new ConflictError(
          `Vocabulary entry is not due for review yet. Next eligible review time: ${currentState.dueAt}.`,
        );
      }

      const nextState = scheduleNextReview(currentState, rating, now);

      const event: VocabularyReviewEvent = {
        id: randomUUID(),
        vocabularyItemId: itemId,
        rating,
        reviewedAt: nextState.updatedAt,
        dueAtBefore: currentState.dueAt,
        dueAtAfter: nextState.dueAt,
        cardStateBefore: currentState.cardState,
        cardStateAfter: nextState.cardState,
        intervalDaysBefore: currentState.intervalDays,
        intervalDaysAfter: nextState.intervalDays,
        easeFactorBefore: currentState.easeFactor,
        easeFactorAfter: nextState.easeFactor,
        repetitionsBefore: currentState.repetitions,
        repetitionsAfter: nextState.repetitions,
        lapsesBefore: currentState.lapses,
        lapsesAfter: nextState.lapses,
      };

      this.db
        .prepare(
          `INSERT INTO vocabulary_review_events (
            id, vocabulary_item_id, rating, reviewed_at,
            due_at_before, due_at_after,
            card_state_before, card_state_after,
            interval_days_before, interval_days_after,
            ease_factor_before, ease_factor_after,
            repetitions_before, repetitions_after,
            lapses_before, lapses_after
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          event.id,
          event.vocabularyItemId,
          event.rating,
          event.reviewedAt,
          event.dueAtBefore,
          event.dueAtAfter,
          event.cardStateBefore,
          event.cardStateAfter,
          event.intervalDaysBefore,
          event.intervalDaysAfter,
          event.easeFactorBefore,
          event.easeFactorAfter,
          event.repetitionsBefore,
          event.repetitionsAfter,
          event.lapsesBefore,
          event.lapsesAfter,
        );

      const updateResult = this.db
        .prepare(
          `UPDATE vocabulary_review_states
           SET card_state = ?,
               ease_factor = ?,
               interval_days = ?,
               repetitions = ?,
               lapses = ?,
               due_at = ?,
               last_reviewed_at = ?,
               updated_at = ?
           WHERE vocabulary_item_id = ?`,
        )
        .run(
          nextState.cardState,
          nextState.easeFactor,
          nextState.intervalDays,
          nextState.repetitions,
          nextState.lapses,
          nextState.dueAt,
          nextState.lastReviewedAt,
          nextState.updatedAt,
          itemId,
        );

      if (updateResult.changes !== 1) {
        throw new AppError(
          500,
          "INTERNAL_ERROR",
          `Failed to update review state for vocabulary item ${itemId}`,
        );
      }

      return {
        reviewState: nextState,
        event,
      };
    });

    return recordReview();
  }

  listHistoryForPath(
    learningPathId: string,
    itemId: string,
    limit = 20,
  ): VocabularyReviewEvent[] | null {
    const exists = this.db
      .prepare(
        `SELECT id
         FROM vocabulary_items
         WHERE id = ? AND learning_path_id = ?`,
      )
      .get(itemId, learningPathId) as { id: string } | undefined;

    if (!exists) {
      return null;
    }

    const rows = this.db
      .prepare(
        `SELECT id, vocabulary_item_id, rating, reviewed_at,
                due_at_before, due_at_after,
                card_state_before, card_state_after,
                interval_days_before, interval_days_after,
                ease_factor_before, ease_factor_after,
                repetitions_before, repetitions_after,
                lapses_before, lapses_after
         FROM vocabulary_review_events
         WHERE vocabulary_item_id = ?
         ORDER BY reviewed_at DESC, id DESC
         LIMIT ?`,
      )
      .all(itemId, limit) as ReviewEventRow[];

    return rows.map(mapReviewEventRow);
  }
}
