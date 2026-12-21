import {
  LEARNING_INTELLIGENCE_WINDOW_DAYS,
  type LearningIntelligenceDueVocabularyItem,
  type LearningIntelligenceObservationSummary,
  type LearningIntelligenceObservationsByKind,
  type LearningIntelligenceSnapshot,
  type LearningIntelligenceVocabularyMetrics,
  type LearningPracticeRecommendation,
  type LearningRecommendationKind,
  type VocabularyPartOfSpeech,
} from "@mypersonaltutor/shared";
import type { LearnerProfileRepository } from "../../database/repositories/learner-profile.repository.js";
import type {
  LearningIntelligenceRepository,
  RawActiveObservationRow,
  RawDueVocabularyRow,
} from "../../database/repositories/learning-intelligence.repository.js";
import type { LearningPathRepository } from "../../database/repositories/learning-path.repository.js";
import { NotFoundError } from "../../plugins/error-handler.js";

/** Documented bounds and deterministic recommendation thresholds for Milestone 05. */
export const LEARNING_INTELLIGENCE_LIMITS = {
  windowDays: LEARNING_INTELLIGENCE_WINDOW_DAYS,
  maxObservationsPerKind: 3,
  maxObservationTitleLength: 100,
  maxObservationDescriptionLength: 240,
  maxDueVocabularySample: 5,
  maxVocabularyTermLength: 80,
  maxVocabularyMeaningLength: 140,
  maxRecommendations: 4,
  maxRecommendationTitleLength: 120,
  maxRecommendationRationaleLength: 260,
  minReviewsForDifficultySignal: 5,
  highDifficultyRatioThreshold: 0.35,
} as const;

export interface TutorLearningObservationItem {
  title: string;
  summary: string;
}

export interface TutorLearningDueVocabularyItem {
  term: string;
  meaning: string;
  partOfSpeech?: VocabularyPartOfSpeech | undefined;
  needsExtraRetrieval?: true | undefined;
}

/**
 * Bounded, sanitized, non-operational learning context derived strictly from
 * `LearningIntelligenceSnapshot` and passed into `buildTutorInstructions`.
 * Deliberately omits database IDs, timestamps, evidence counts, evidence notes,
 * raw review histories, vocabulary notes/examples, and raw transcripts.
 */
export interface TutorLearningContext {
  recurringErrors: TutorLearningObservationItem[];
  demonstratedStrengths: TutorLearningObservationItem[];
  learningStrategies: TutorLearningObservationItem[];
  dueVocabulary: TutorLearningDueVocabularyItem[];
  suggestedFocus: string[];
}

export interface LearningIntelligenceServiceDeps {
  learners: LearnerProfileRepository;
  learningPaths: LearningPathRepository;
  intelligence: LearningIntelligenceRepository;
  nowProvider?: (() => Date) | undefined;
}

const RECOMMENDATION_KIND_ORDER: Record<LearningRecommendationKind, number> = {
  recurring_error_practice: 0,
  vocabulary_recall: 1,
  strength_extension: 2,
};

/**
 * Normalize Unicode NFC, replace ASCII control characters and newlines with
 * single spaces, trim, and bound cleanly to `maxLength` characters.
 */
export function sanitizeAndBoundText(value: string, maxLength: number): string {
  const cleaned = value
    .normalize("NFC")
    // Replace control characters (including CR/LF/TAB) with spaces so persisted
    // values remain single-line, bounded, and predictable in both UI and JSON.
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  if (maxLength <= 1) {
    return cleaned.slice(0, Math.max(0, maxLength));
  }
  return `${cleaned.slice(0, maxLength - 1).trimEnd()}…`;
}

function mapBoundedObservation(
  row: RawActiveObservationRow,
): LearningIntelligenceObservationSummary {
  return {
    id: row.id,
    kind: row.kind,
    title: sanitizeAndBoundText(
      row.title,
      LEARNING_INTELLIGENCE_LIMITS.maxObservationTitleLength,
    ),
    description: sanitizeAndBoundText(
      row.description,
      LEARNING_INTELLIGENCE_LIMITS.maxObservationDescriptionLength,
    ),
    evidenceCount: row.evidenceCount,
    updatedAt: row.updatedAt,
  };
}

function mapBoundedDueVocabulary(
  row: RawDueVocabularyRow,
): LearningIntelligenceDueVocabularyItem {
  return {
    id: row.id,
    term: sanitizeAndBoundText(
      row.term,
      LEARNING_INTELLIGENCE_LIMITS.maxVocabularyTermLength,
    ),
    meaning: sanitizeAndBoundText(
      row.meaning,
      LEARNING_INTELLIGENCE_LIMITS.maxVocabularyMeaningLength,
    ),
    partOfSpeech: row.partOfSpeech,
    cardState: row.cardState,
    lapses: row.lapses,
    recentDifficultCount: row.recentDifficultCount,
    dueAt: row.dueAt,
  };
}

function roundRatio(numerator: number, denominator: number): number {
  return Math.round((numerator / denominator) * 1000) / 1000;
}

function formatQuotedTermList(
  items: readonly LearningIntelligenceDueVocabularyItem[],
  maxTerms = 3,
): string {
  const terms = items
    .slice(0, maxTerms)
    .map((item) => `"${item.term}"`)
    .filter((entry) => entry.length > 2);
  if (terms.length === 0) {
    return "";
  }
  if (terms.length === 1) {
    return terms[0]!;
  }
  if (terms.length === 2) {
    return `${terms[0]} and ${terms[1]}`;
  }
  return `${terms.slice(0, -1).join(", ")}, and ${terms[terms.length - 1]}`;
}

interface RankedRecommendationCandidate {
  priority: number;
  recommendation: LearningPracticeRecommendation;
}

/**
 * Pure, deterministic recommendation engine shared by both the learner-facing
 * API snapshot and the Realtime tutor context. Never calls an external AI model
 * and never fabricates recommendations when no meaningful evidence exists.
 */
export function deriveLearningRecommendations(input: {
  observations: LearningIntelligenceObservationsByKind;
  vocabulary: LearningIntelligenceVocabularyMetrics;
  dueVocabularySample: readonly LearningIntelligenceDueVocabularyItem[];
}): LearningPracticeRecommendation[] {
  const candidates: RankedRecommendationCandidate[] = [];

  // 1. Recurring-error practice recommendations (up to 2 highest-ranked active errors)
  const topRecurringErrors = input.observations.recurringErrors.slice(0, 2);
  topRecurringErrors.forEach((observation, index) => {
    const isPrimary = index === 0;
    const hasMultiSessionEvidence = observation.evidenceCount >= 2;
    const priority = isPrimary ? (hasMultiSessionEvidence ? 100 : 80) : 55;

    const evidencePrefix =
      observation.evidenceCount >= 2
        ? `Observed across ${observation.evidenceCount} practice sessions.`
        : observation.evidenceCount === 1
          ? "Observed in a recent practice session."
          : "Active focus area in your learning observations.";

    candidates.push({
      priority,
      recommendation: {
        id: `rec:recurring_error_practice:${observation.id}`,
        kind: "recurring_error_practice",
        title: sanitizeAndBoundText(
          `Focus on: ${observation.title}`,
          LEARNING_INTELLIGENCE_LIMITS.maxRecommendationTitleLength,
        ),
        rationale: sanitizeAndBoundText(
          `${evidencePrefix} ${observation.description}`,
          LEARNING_INTELLIGENCE_LIMITS.maxRecommendationRationaleLength,
        ),
      },
    });
  });

  // 2. Vocabulary recall recommendation when active vocabulary entries are due
  const { dueCount, recentReviews } = input.vocabulary;
  if (dueCount > 0) {
    const difficultDueItems = input.dueVocabularySample.filter(
      (item) =>
        item.cardState === "relearning" ||
        item.lapses > 0 ||
        item.recentDifficultCount > 0,
    );
    const hasMeaningfulHighDifficulty =
      recentReviews.total >=
        LEARNING_INTELLIGENCE_LIMITS.minReviewsForDifficultySignal &&
      recentReviews.difficultRatio !== null &&
      recentReviews.difficultRatio >=
        LEARNING_INTELLIGENCE_LIMITS.highDifficultyRatioThreshold;

    const prioritizeVocabulary =
      hasMeaningfulHighDifficulty || difficultDueItems.length > 0;
    const priority = prioritizeVocabulary ? 95 : 75;

    const termLabel = dueCount === 1 ? "1 item due" : `${dueCount} items due`;
    const title = prioritizeVocabulary
      ? `Reinforce due vocabulary (${termLabel})`
      : `Review due vocabulary (${termLabel})`;

    const sampleText = formatQuotedTermList(input.dueVocabularySample, 3);
    const sampleClause = sampleText
      ? ` Starting with ${sampleText} can help strengthen active recall.`
      : "";

    let rationale: string;
    if (hasMeaningfulHighDifficulty) {
      rationale = `${recentReviews.difficultCount} of ${recentReviews.total} reviews in the last ${recentReviews.windowDays} days were rated Again or Hard, and ${termLabel} now.${sampleClause}`;
    } else if (difficultDueItems.length > 0) {
      const trickyCount = difficultDueItems.length;
      const trickyLabel =
        trickyCount === 1
          ? "1 due entry has prior lapses or recent Again/Hard ratings"
          : `${trickyCount} due entries have prior lapses or recent Again/Hard ratings`;
      rationale = `${termLabel}, and ${trickyLabel}.${sampleClause}`;
    } else {
      rationale = `${termLabel} in your spaced-repetition queue.${sampleClause}`;
    }

    candidates.push({
      priority,
      recommendation: {
        id: "rec:vocabulary_recall:due",
        kind: "vocabulary_recall",
        title: sanitizeAndBoundText(
          title,
          LEARNING_INTELLIGENCE_LIMITS.maxRecommendationTitleLength,
        ),
        rationale: sanitizeAndBoundText(
          rationale,
          LEARNING_INTELLIGENCE_LIMITS.maxRecommendationRationaleLength,
        ),
      },
    });
  }

  // 3. Strength-extension recommendation when active demonstrated-strength evidence exists
  const topStrength = input.observations.demonstratedStrengths[0];
  if (topStrength) {
    const strengthPrefix =
      topStrength.evidenceCount >= 2
        ? `Demonstrated across ${topStrength.evidenceCount} practice sessions.`
        : topStrength.evidenceCount === 1
          ? "Demonstrated in a recent practice session."
          : "Active strength in your learning observations.";

    candidates.push({
      priority: 60,
      recommendation: {
        id: `rec:strength_extension:${topStrength.id}`,
        kind: "strength_extension",
        title: sanitizeAndBoundText(
          `Build on: ${topStrength.title}`,
          LEARNING_INTELLIGENCE_LIMITS.maxRecommendationTitleLength,
        ),
        rationale: sanitizeAndBoundText(
          `${strengthPrefix} Use this strength as a foundation to try slightly more varied expression. ${topStrength.description}`,
          LEARNING_INTELLIGENCE_LIMITS.maxRecommendationRationaleLength,
        ),
      },
    });
  }

  // Deterministic ordering, deduplication by stable ID, and strict cap
  candidates.sort((a, b) => {
    if (a.priority !== b.priority) {
      return b.priority - a.priority;
    }
    const kindDiff =
      RECOMMENDATION_KIND_ORDER[a.recommendation.kind] -
      RECOMMENDATION_KIND_ORDER[b.recommendation.kind];
    if (kindDiff !== 0) {
      return kindDiff;
    }
    return a.recommendation.id.localeCompare(b.recommendation.id);
  });

  const seenIds = new Set<string>();
  const results: LearningPracticeRecommendation[] = [];
  for (const candidate of candidates) {
    if (seenIds.has(candidate.recommendation.id)) {
      continue;
    }
    seenIds.add(candidate.recommendation.id);
    results.push(candidate.recommendation);
    if (results.length >= LEARNING_INTELLIGENCE_LIMITS.maxRecommendations) {
      break;
    }
  }

  return results;
}

/**
 * Derive the bounded, prompt-safe `TutorLearningContext` directly from a
 * `LearningIntelligenceSnapshot`. Returns `null` when no active observations,
 * due vocabulary, or recommendations exist so baseline tutor behavior is preserved.
 */
export function buildTutorLearningContext(
  snapshot: LearningIntelligenceSnapshot,
): TutorLearningContext | null {
  const recurringErrors = snapshot.observations.recurringErrors
    .slice(0, LEARNING_INTELLIGENCE_LIMITS.maxObservationsPerKind)
    .map((obs) => ({
      title: obs.title,
      summary: obs.description,
    }));

  const demonstratedStrengths = snapshot.observations.demonstratedStrengths
    .slice(0, LEARNING_INTELLIGENCE_LIMITS.maxObservationsPerKind)
    .map((obs) => ({
      title: obs.title,
      summary: obs.description,
    }));

  const learningStrategies = snapshot.observations.learningStrategies
    .slice(0, LEARNING_INTELLIGENCE_LIMITS.maxObservationsPerKind)
    .map((obs) => ({
      title: obs.title,
      summary: obs.description,
    }));

  const dueVocabulary = snapshot.dueVocabularySample
    .slice(0, LEARNING_INTELLIGENCE_LIMITS.maxDueVocabularySample)
    .map((item): TutorLearningDueVocabularyItem => {
      const entry: TutorLearningDueVocabularyItem = {
        term: item.term,
        meaning: item.meaning,
      };
      if (item.partOfSpeech !== null) {
        entry.partOfSpeech = item.partOfSpeech;
      }
      if (
        item.cardState === "relearning" ||
        item.lapses > 0 ||
        item.recentDifficultCount > 0
      ) {
        entry.needsExtraRetrieval = true;
      }
      return entry;
    });

  const suggestedFocus = snapshot.recommendations
    .slice(0, LEARNING_INTELLIGENCE_LIMITS.maxRecommendations)
    .map((rec) => rec.title);

  if (
    recurringErrors.length === 0 &&
    demonstratedStrengths.length === 0 &&
    learningStrategies.length === 0 &&
    dueVocabulary.length === 0 &&
    suggestedFocus.length === 0
  ) {
    return null;
  }

  return {
    recurringErrors,
    demonstratedStrengths,
    learningStrategies,
    dueVocabulary,
    suggestedFocus,
  };
}

/**
 * Single authoritative domain service for Milestone 05 Learning Intelligence.
 * Produces both the learner-facing snapshot/recommendations and the bounded
 * persisted learning context consumed by Realtime tutor instruction assembly.
 */
export class LearningIntelligenceService {
  private readonly nowProvider: () => Date;

  constructor(private readonly deps: LearningIntelligenceServiceDeps) {
    this.nowProvider = deps.nowProvider ?? (() => new Date());
  }

  getForLearnerPath(
    learnerId: string,
    learningPathId: string,
  ): LearningIntelligenceSnapshot {
    const learner = this.deps.learners.findById(learnerId);
    if (!learner) {
      throw new NotFoundError(`Learner profile ${learnerId} was not found`);
    }

    const learningPath = this.deps.learningPaths.findByIdForLearner(
      learner.id,
      learningPathId,
    );
    if (!learningPath) {
      throw new NotFoundError(
        `Learning path ${learningPathId} was not found for learner ${learner.id}`,
      );
    }

    const raw = this.deps.intelligence.readPathSnapshot(learningPath.id, {
      asOf: this.nowProvider(),
      windowDays: LEARNING_INTELLIGENCE_LIMITS.windowDays,
      maxObservationsPerKind:
        LEARNING_INTELLIGENCE_LIMITS.maxObservationsPerKind,
      maxDueVocabularySample:
        LEARNING_INTELLIGENCE_LIMITS.maxDueVocabularySample,
    });

    const observations: LearningIntelligenceObservationsByKind = {
      recurringErrors: raw.recurringErrors.map(mapBoundedObservation),
      demonstratedStrengths: raw.demonstratedStrengths.map(
        mapBoundedObservation,
      ),
      learningStrategies: raw.learningStrategies.map(mapBoundedObservation),
    };

    const difficultCount = raw.recentReviews.again + raw.recentReviews.hard;
    const difficultRatio =
      raw.recentReviews.total >=
      LEARNING_INTELLIGENCE_LIMITS.minReviewsForDifficultySignal
        ? roundRatio(difficultCount, raw.recentReviews.total)
        : null;

    const vocabulary: LearningIntelligenceVocabularyMetrics = {
      activeCount: raw.vocabulary.activeCount,
      dueCount: raw.vocabulary.dueCount,
      cardStates: { ...raw.vocabulary.cardStates },
      recentReviews: {
        windowDays: LEARNING_INTELLIGENCE_LIMITS.windowDays,
        total: raw.recentReviews.total,
        ratings: {
          again: raw.recentReviews.again,
          hard: raw.recentReviews.hard,
          good: raw.recentReviews.good,
          easy: raw.recentReviews.easy,
        },
        difficultCount,
        difficultRatio,
      },
    };

    const dueVocabularySample = raw.dueVocabularySample.map(
      mapBoundedDueVocabulary,
    );

    const recommendations = deriveLearningRecommendations({
      observations,
      vocabulary,
      dueVocabularySample,
    });

    return {
      learnerId: learner.id,
      learningPathId: learningPath.id,
      targetLanguage: learningPath.targetLanguage,
      generatedAt: raw.asOfIso,
      vocabulary,
      dueVocabularySample,
      observations,
      recommendations,
    };
  }

  getTutorContextForPath(
    learnerId: string,
    learningPathId: string,
  ): TutorLearningContext | null {
    const snapshot = this.getForLearnerPath(learnerId, learningPathId);
    return buildTutorLearningContext(snapshot);
  }
}
