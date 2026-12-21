import type { FastifyInstance } from "fastify";
import {
  closeDatabase,
  openDatabase,
  type SqliteDatabase,
} from "../database/connection.js";
import { runMigrations } from "../database/migrations/index.js";
import { LearnerProfileRepository } from "../database/repositories/learner-profile.repository.js";
import { LearningIntelligenceRepository } from "../database/repositories/learning-intelligence.repository.js";
import { LearningObservationRepository } from "../database/repositories/learning-observation.repository.js";
import { LearningPathRepository } from "../database/repositories/learning-path.repository.js";
import { LocalDataRepository } from "../database/repositories/local-data.repository.js";
import { PracticeSessionSummaryRepository } from "../database/repositories/practice-session-summary.repository.js";
import { PracticeSessionRepository } from "../database/repositories/practice-session.repository.js";
import { SessionAnalysisJobRepository } from "../database/repositories/session-analysis-job.repository.js";
import { VocabularyReviewRepository } from "../database/repositories/vocabulary-review.repository.js";
import { VocabularyRepository } from "../database/repositories/vocabulary.repository.js";

export interface DatabaseContext {
  db: SqliteDatabase;
  learners: LearnerProfileRepository;
  learningPaths: LearningPathRepository;
  sessions: PracticeSessionRepository;
  sessionSummaries: PracticeSessionSummaryRepository;
  sessionAnalysisJobs: SessionAnalysisJobRepository;
  observations: LearningObservationRepository;
  vocabulary: VocabularyRepository;
  vocabularyReviews: VocabularyReviewRepository;
  learningIntelligence: LearningIntelligenceRepository;
  localData: LocalDataRepository;
  ownsConnection: boolean;
}

/**
 * Initialize SQLite connection (if not injected), run pending migrations,
 * instantiate repositories, and attach graceful shutdown cleanup to Fastify.
 */
export function registerDatabase(
  app: FastifyInstance,
  options: {
    databasePath: string;
    database?: SqliteDatabase | undefined;
    nowProvider?: (() => Date) | undefined;
  },
): DatabaseContext {
  const ownsConnection = options.database === undefined;
  const db = options.database ?? openDatabase(options.databasePath);

  db.pragma("foreign_keys = ON");
  runMigrations(db);

  if (ownsConnection) {
    app.addHook("onClose", async () => {
      closeDatabase(db);
    });
  }

  return {
    db,
    learners: new LearnerProfileRepository(db),
    learningPaths: new LearningPathRepository(db),
    sessions: new PracticeSessionRepository(db, options.nowProvider),
    sessionSummaries: new PracticeSessionSummaryRepository(
      db,
      options.nowProvider,
    ),
    sessionAnalysisJobs: new SessionAnalysisJobRepository(
      db,
      options.nowProvider,
    ),
    observations: new LearningObservationRepository(db, options.nowProvider),
    vocabulary: new VocabularyRepository(db, options.nowProvider),
    vocabularyReviews: new VocabularyReviewRepository(db, options.nowProvider),
    learningIntelligence: new LearningIntelligenceRepository(db),
    localData: new LocalDataRepository(db, options.nowProvider),
    ownsConnection,
  };
}
