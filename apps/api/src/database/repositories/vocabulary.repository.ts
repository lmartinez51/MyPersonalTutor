import { randomUUID } from "node:crypto";
import type {
  VocabularyItem,
  VocabularyPartOfSpeech,
  VocabularyStatus,
  VocabularyStatusFilter,
} from "@mypersonaltutor/shared";
import { ConflictError, ValidationError } from "../../plugins/error-handler.js";
import type { SqliteDatabase } from "../connection.js";
import {
  cleanVocabularyTerm,
  escapeLikePattern,
  normalizeVocabularyTerm,
} from "../vocabulary-utils.js";
import { createInitialReviewState } from "../../modules/reviews/scheduler.js";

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

export interface CreateVocabularyItemInput {
  learningPathId: string;
  term: string;
  meaning: string;
  partOfSpeech?: VocabularyPartOfSpeech | null | undefined;
  exampleSentence?: string | null | undefined;
  exampleTranslation?: string | null | undefined;
  notes?: string | null | undefined;
  sourceSessionId?: string | null | undefined;
}

export interface UpdateVocabularyItemInput {
  term?: string | undefined;
  meaning?: string | undefined;
  partOfSpeech?: VocabularyPartOfSpeech | null | undefined;
  exampleSentence?: string | null | undefined;
  exampleTranslation?: string | null | undefined;
  notes?: string | null | undefined;
  status?: VocabularyStatus | undefined;
}

export interface ListVocabularyItemsFilter {
  status?: VocabularyStatusFilter | undefined;
  q?: string | undefined;
}

const VOCABULARY_SELECT_COLUMNS = `id, learning_path_id, term, normalized_term,
  meaning, part_of_speech, example_sentence, example_translation, notes,
  source_session_id, status, created_at, updated_at`;

function mapRow(row: VocabularyItemRow): VocabularyItem {
  return {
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
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const message = error.message.toLowerCase();
  return (
    message.includes("unique constraint failed") ||
    message.includes("constraint_unique")
  );
}

function isForeignKeyConstraintError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const message = error.message.toLowerCase();
  return (
    message.includes("foreign key constraint failed") ||
    message.includes("constraint_foreignkey")
  );
}

/** SQLite persistence repository for learning-path-scoped vocabulary items. */
export class VocabularyRepository {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly nowProvider: () => Date = () => new Date(),
  ) {}

  private buildDuplicateConflictError(
    learningPathId: string,
    normalizedTerm: string,
    fallbackTerm: string,
  ): ConflictError {
    const existing = this.db
      .prepare(
        `SELECT term, status
         FROM vocabulary_items
         WHERE learning_path_id = ? AND normalized_term = ?`,
      )
      .get(learningPathId, normalizedTerm) as
      | { term: string; status: VocabularyStatus }
      | undefined;

    const label = existing?.term ?? fallbackTerm;
    if (existing?.status === "archived") {
      return new ConflictError(
        `An archived vocabulary entry for "${label}" already exists in this learning path. Restore it from Archived instead of creating a duplicate.`,
      );
    }

    return new ConflictError(
      `An active vocabulary entry for "${label}" already exists in this learning path.`,
    );
  }

  private assertSourceSessionBelongsToPath(
    learningPathId: string,
    sourceSessionId: string,
  ): void {
    const row = this.db
      .prepare(
        `SELECT learning_path_id
         FROM practice_sessions
         WHERE id = ?`,
      )
      .get(sourceSessionId) as { learning_path_id: string } | undefined;

    if (!row) {
      throw new ValidationError(
        "The specified source practice session does not exist",
        [
          {
            field: "sourceSessionId",
            message: "Source practice session was not found",
          },
        ],
      );
    }

    if (row.learning_path_id !== learningPathId) {
      throw new ValidationError(
        "The specified source practice session belongs to a different learning path",
        [
          {
            field: "sourceSessionId",
            message:
              "Source practice session must belong to the same learning path",
          },
        ],
      );
    }
  }

  create(input: CreateVocabularyItemInput): VocabularyItem {
    const id = randomUUID();
    const now = this.nowProvider().toISOString();
    const cleanedTerm = cleanVocabularyTerm(input.term);
    const normalizedTerm = normalizeVocabularyTerm(input.term);
    const meaning = input.meaning.normalize("NFC").trim();
    const partOfSpeech = input.partOfSpeech ?? null;
    const exampleSentence = input.exampleSentence ?? null;
    const exampleTranslation = input.exampleTranslation ?? null;
    const notes = input.notes ?? null;
    const sourceSessionId = input.sourceSessionId ?? null;

    if (sourceSessionId !== null) {
      this.assertSourceSessionBelongsToPath(
        input.learningPathId,
        sourceSessionId,
      );
    }

    const initialReviewState = createInitialReviewState(id, now);
    const insertBoth = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO vocabulary_items (
            id, learning_path_id, term, normalized_term, meaning,
            part_of_speech, example_sentence, example_translation, notes,
            source_session_id, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
        )
        .run(
          id,
          input.learningPathId,
          cleanedTerm,
          normalizedTerm,
          meaning,
          partOfSpeech,
          exampleSentence,
          exampleTranslation,
          notes,
          sourceSessionId,
          now,
          now,
        );

      this.db
        .prepare(
          `INSERT INTO vocabulary_review_states (
            vocabulary_item_id, card_state, ease_factor, interval_days,
            repetitions, lapses, due_at, last_reviewed_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          initialReviewState.vocabularyItemId,
          initialReviewState.cardState,
          initialReviewState.easeFactor,
          initialReviewState.intervalDays,
          initialReviewState.repetitions,
          initialReviewState.lapses,
          initialReviewState.dueAt,
          initialReviewState.lastReviewedAt,
          initialReviewState.updatedAt,
        );
    });

    try {
      insertBoth();
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw this.buildDuplicateConflictError(
          input.learningPathId,
          normalizedTerm,
          cleanedTerm,
        );
      }
      if (isForeignKeyConstraintError(error) && sourceSessionId !== null) {
        throw new ValidationError(
          "Source practice session does not belong to the selected learning path",
          [
            {
              field: "sourceSessionId",
              message:
                "Source practice session must exist in the same learning path",
            },
          ],
        );
      }
      throw error;
    }

    return {
      id,
      learningPathId: input.learningPathId,
      term: cleanedTerm,
      normalizedTerm,
      meaning,
      partOfSpeech,
      exampleSentence,
      exampleTranslation,
      notes,
      sourceSessionId,
      status: "active",
      createdAt: now,
      updatedAt: now,
    };
  }

  findByIdForPath(learningPathId: string, itemId: string): VocabularyItem | null {
    const row = this.db
      .prepare(
        `SELECT ${VOCABULARY_SELECT_COLUMNS}
         FROM vocabulary_items
         WHERE id = ? AND learning_path_id = ?`,
      )
      .get(itemId, learningPathId) as VocabularyItemRow | undefined;

    return row ? mapRow(row) : null;
  }

  listByPath(
    learningPathId: string,
    filter?: ListVocabularyItemsFilter,
  ): VocabularyItem[] {
    const status = filter?.status ?? "active";
    const conditions: string[] = ["learning_path_id = ?"];
    const params: string[] = [learningPathId];

    if (status !== "all") {
      conditions.push("status = ?");
      params.push(status);
    }

    const rawQuery = filter?.q?.trim();
    if (rawQuery) {
      const normalizedQuery = normalizeVocabularyTerm(rawQuery);
      const pattern = `%${escapeLikePattern(normalizedQuery)}%`;
      const rawLowerPattern = `%${escapeLikePattern(rawQuery.normalize("NFC").toLowerCase())}%`;
      conditions.push(
        "(normalized_term LIKE ? ESCAPE '\\' OR lower(term) LIKE ? ESCAPE '\\' OR lower(meaning) LIKE ? ESCAPE '\\')",
      );
      params.push(pattern, rawLowerPattern, rawLowerPattern);
    }

    const rows = this.db
      .prepare(
        `SELECT ${VOCABULARY_SELECT_COLUMNS}
         FROM vocabulary_items
         WHERE ${conditions.join(" AND ")}
         ORDER BY normalized_term ASC, id ASC`,
      )
      .all(...params) as VocabularyItemRow[];

    return rows.map(mapRow);
  }

  updateForPath(
    learningPathId: string,
    itemId: string,
    patch: UpdateVocabularyItemInput,
  ): VocabularyItem | null {
    const existing = this.findByIdForPath(learningPathId, itemId);
    if (!existing) {
      return null;
    }

    const nextTerm =
      patch.term !== undefined ? cleanVocabularyTerm(patch.term) : existing.term;
    const nextNormalizedTerm =
      patch.term !== undefined
        ? normalizeVocabularyTerm(patch.term)
        : existing.normalizedTerm;
    const nextMeaning =
      patch.meaning !== undefined
        ? patch.meaning.normalize("NFC").trim()
        : existing.meaning;

    const updated: VocabularyItem = {
      ...existing,
      term: nextTerm,
      normalizedTerm: nextNormalizedTerm,
      meaning: nextMeaning,
      partOfSpeech:
        patch.partOfSpeech !== undefined
          ? patch.partOfSpeech
          : existing.partOfSpeech,
      exampleSentence:
        patch.exampleSentence !== undefined
          ? patch.exampleSentence
          : existing.exampleSentence,
      exampleTranslation:
        patch.exampleTranslation !== undefined
          ? patch.exampleTranslation
          : existing.exampleTranslation,
      notes: patch.notes !== undefined ? patch.notes : existing.notes,
      status: patch.status ?? existing.status,
      updatedAt: this.nowProvider().toISOString(),
    };

    try {
      this.db
        .prepare(
          `UPDATE vocabulary_items
           SET term = ?,
               normalized_term = ?,
               meaning = ?,
               part_of_speech = ?,
               example_sentence = ?,
               example_translation = ?,
               notes = ?,
               status = ?,
               updated_at = ?
           WHERE id = ? AND learning_path_id = ?`,
        )
        .run(
          updated.term,
          updated.normalizedTerm,
          updated.meaning,
          updated.partOfSpeech,
          updated.exampleSentence,
          updated.exampleTranslation,
          updated.notes,
          updated.status,
          updated.updatedAt,
          itemId,
          learningPathId,
        );
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw this.buildDuplicateConflictError(
          learningPathId,
          updated.normalizedTerm,
          updated.term,
        );
      }
      throw error;
    }

    return updated;
  }

  deleteForPath(learningPathId: string, itemId: string): boolean {
    const result = this.db
      .prepare(
        "DELETE FROM vocabulary_items WHERE id = ? AND learning_path_id = ?",
      )
      .run(itemId, learningPathId);
    return result.changes > 0;
  }
}
