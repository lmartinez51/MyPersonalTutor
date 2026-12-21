import type {
  LearningObservationKind,
  VocabularyPartOfSpeech,
  VocabularyReviewCardState,
} from "@mypersonaltutor/shared";
import type { SqliteDatabase } from "../connection.js";

export interface RawActiveObservationRow {
  id: string;
  kind: LearningObservationKind;
  title: string;
  description: string;
  evidenceCount: number;
  updatedAt: string;
}

export interface RawVocabularyAggregate {
  activeCount: number;
  dueCount: number;
  cardStates: {
    new: number;
    learning: number;
    review: number;
    relearning: number;
  };
}

export interface RawRecentReviewsAggregate {
  total: number;
  again: number;
  hard: number;
  good: number;
  easy: number;
}

export interface RawDueVocabularyRow {
  id: string;
  term: string;
  meaning: string;
  partOfSpeech: VocabularyPartOfSpeech | null;
  cardState: VocabularyReviewCardState;
  lapses: number;
  recentDifficultCount: number;
  dueAt: string;
}

export interface PathLearningIntelligenceReadResult {
  asOfIso: string;
  recurringErrors: RawActiveObservationRow[];
  demonstratedStrengths: RawActiveObservationRow[];
  learningStrategies: RawActiveObservationRow[];
  vocabulary: RawVocabularyAggregate;
  recentReviews: RawRecentReviewsAggregate;
  dueVocabularySample: RawDueVocabularyRow[];
}

export interface ReadPathLearningIntelligenceOptions {
  asOf: Date;
  windowDays: number;
  maxObservationsPerKind: number;
  maxDueVocabularySample: number;
}

interface ActiveObservationSqlRow {
  id: string;
  kind: LearningObservationKind;
  title: string;
  description: string;
  evidence_count: number;
  updated_at: string;
}

interface VocabularyAggregateSqlRow {
  active_count: number;
  due_count: number;
  state_new: number;
  state_learning: number;
  state_review: number;
  state_relearning: number;
}

interface RecentReviewsAggregateSqlRow {
  total_reviews: number;
  rating_again: number;
  rating_hard: number;
  rating_good: number;
  rating_easy: number;
}

interface DueVocabularySqlRow {
  id: string;
  term: string;
  meaning: string;
  part_of_speech: VocabularyPartOfSpeech | null;
  card_state: VocabularyReviewCardState;
  lapses: number;
  recent_difficult_count: number;
  due_at: string;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function mapActiveObservationRow(
  row: ActiveObservationSqlRow,
): RawActiveObservationRow {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    description: row.description,
    evidenceCount: Number(row.evidence_count),
    updatedAt: row.updated_at,
  };
}

function mapDueVocabularyRow(row: DueVocabularySqlRow): RawDueVocabularyRow {
  return {
    id: row.id,
    term: row.term,
    meaning: row.meaning,
    partOfSpeech: row.part_of_speech,
    cardState: row.card_state,
    lapses: Number(row.lapses),
    recentDifficultCount: Number(row.recent_difficult_count),
    dueAt: row.due_at,
  };
}

/**
 * Strictly read-only SQLite repository that gathers bounded, path-scoped
 * active observations and spaced-repetition metrics in a single consistent
 * read transaction.
 *
 * Deliberately excludes:
 * - resolved and archived observations
 * - observation evidence notes and supporting session rows
 * - archived vocabulary items and their review metrics
 * - vocabulary notes, example sentences, translations, and source_session_id
 * - practice session transcripts and analysis jobs
 */
export class LearningIntelligenceRepository {
  constructor(private readonly db: SqliteDatabase) {}

  readPathSnapshot(
    learningPathId: string,
    options: ReadPathLearningIntelligenceOptions,
  ): PathLearningIntelligenceReadResult {
    const asOfMs = options.asOf.getTime();
    const asOfIso = options.asOf.toISOString();
    const windowStartIso = new Date(
      asOfMs - options.windowDays * MS_PER_DAY,
    ).toISOString();

    const readTransaction = this.db.transaction(
      (): PathLearningIntelligenceReadResult => {
        const readActiveObservationsByKind = (
          kind: LearningObservationKind,
        ): RawActiveObservationRow[] => {
          const rows = this.db
            .prepare(
              `SELECT
                 o.id,
                 o.kind,
                 o.title,
                 o.description,
                 (
                   SELECT COUNT(*)
                   FROM learning_observation_evidence e
                   WHERE e.observation_id = o.id
                     AND e.learning_path_id = o.learning_path_id
                 ) AS evidence_count,
                 o.updated_at
               FROM learning_observations o
               WHERE o.learning_path_id = ?
                 AND o.status = 'active'
                 AND o.kind = ?
               ORDER BY evidence_count DESC, o.updated_at DESC, o.id ASC
               LIMIT ?`,
            )
            .all(
              learningPathId,
              kind,
              options.maxObservationsPerKind,
            ) as ActiveObservationSqlRow[];
          return rows.map(mapActiveObservationRow);
        };

        const recurringErrors = readActiveObservationsByKind("recurring_error");
        const demonstratedStrengths = readActiveObservationsByKind(
          "demonstrated_strength",
        );
        const learningStrategies =
          readActiveObservationsByKind("learning_strategy");

        const vocabRow = this.db
          .prepare(
            `SELECT
               COUNT(*) AS active_count,
               COALESCE(SUM(CASE WHEN rs.due_at <= ? THEN 1 ELSE 0 END), 0) AS due_count,
               COALESCE(SUM(CASE WHEN rs.card_state = 'new' THEN 1 ELSE 0 END), 0) AS state_new,
               COALESCE(SUM(CASE WHEN rs.card_state = 'learning' THEN 1 ELSE 0 END), 0) AS state_learning,
               COALESCE(SUM(CASE WHEN rs.card_state = 'review' THEN 1 ELSE 0 END), 0) AS state_review,
               COALESCE(SUM(CASE WHEN rs.card_state = 'relearning' THEN 1 ELSE 0 END), 0) AS state_relearning
             FROM vocabulary_items vi
             INNER JOIN vocabulary_review_states rs
               ON rs.vocabulary_item_id = vi.id
             WHERE vi.learning_path_id = ?
               AND vi.status = 'active'`,
          )
          .get(asOfIso, learningPathId) as VocabularyAggregateSqlRow;

        const reviewRow = this.db
          .prepare(
            `SELECT
               COUNT(*) AS total_reviews,
               COALESCE(SUM(CASE WHEN re.rating = 'again' THEN 1 ELSE 0 END), 0) AS rating_again,
               COALESCE(SUM(CASE WHEN re.rating = 'hard' THEN 1 ELSE 0 END), 0) AS rating_hard,
               COALESCE(SUM(CASE WHEN re.rating = 'good' THEN 1 ELSE 0 END), 0) AS rating_good,
               COALESCE(SUM(CASE WHEN re.rating = 'easy' THEN 1 ELSE 0 END), 0) AS rating_easy
             FROM vocabulary_review_events re
             INNER JOIN vocabulary_items vi
               ON vi.id = re.vocabulary_item_id
             WHERE vi.learning_path_id = ?
               AND vi.status = 'active'
               AND re.reviewed_at >= ?
               AND re.reviewed_at <= ?`,
          )
          .get(
            learningPathId,
            windowStartIso,
            asOfIso,
          ) as RecentReviewsAggregateSqlRow;

        const dueRows = this.db
          .prepare(
            `SELECT
               vi.id,
               vi.term,
               vi.meaning,
               vi.part_of_speech,
               rs.card_state,
               rs.lapses,
               rs.due_at,
               (
                 SELECT COUNT(*)
                 FROM vocabulary_review_events re
                 WHERE re.vocabulary_item_id = vi.id
                   AND re.rating IN ('again', 'hard')
                   AND re.reviewed_at >= ?
                   AND re.reviewed_at <= ?
               ) AS recent_difficult_count
             FROM vocabulary_items vi
             INNER JOIN vocabulary_review_states rs
               ON rs.vocabulary_item_id = vi.id
             WHERE vi.learning_path_id = ?
               AND vi.status = 'active'
               AND rs.due_at <= ?
             ORDER BY
               CASE
                 WHEN rs.card_state = 'relearning' THEN 0
                 WHEN rs.lapses > 0 OR recent_difficult_count > 0 THEN 1
                 WHEN rs.card_state = 'learning' THEN 2
                 WHEN rs.card_state = 'review' THEN 3
                 ELSE 4
               END ASC,
               recent_difficult_count DESC,
               rs.lapses DESC,
               rs.due_at ASC,
               vi.normalized_term ASC,
               vi.id ASC
             LIMIT ?`,
          )
          .all(
            windowStartIso,
            asOfIso,
            learningPathId,
            asOfIso,
            options.maxDueVocabularySample,
          ) as DueVocabularySqlRow[];

        return {
          asOfIso,
          recurringErrors,
          demonstratedStrengths,
          learningStrategies,
          vocabulary: {
            activeCount: Number(vocabRow.active_count),
            dueCount: Number(vocabRow.due_count),
            cardStates: {
              new: Number(vocabRow.state_new),
              learning: Number(vocabRow.state_learning),
              review: Number(vocabRow.state_review),
              relearning: Number(vocabRow.state_relearning),
            },
          },
          recentReviews: {
            total: Number(reviewRow.total_reviews),
            again: Number(reviewRow.rating_again),
            hard: Number(reviewRow.rating_hard),
            good: Number(reviewRow.rating_good),
            easy: Number(reviewRow.rating_easy),
          },
          dueVocabularySample: dueRows.map(mapDueVocabularyRow),
        };
      },
    );

    return readTransaction();
  }
}
