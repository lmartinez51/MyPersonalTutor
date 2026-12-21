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

export interface RegisterDatabaseOptions {
  databasePath: string;
  database?: SqliteDatabase | undefined;
  nowProvider?: (() => Date) | undefined;
  managedDataDir?: string | null | undefined;
  registerCloseHook?: boolean | undefined;
  onDatabaseClosed?: (() => void) | undefined;
}

/**
 * Attach the owned SQLite close hook to Fastify. Because Fastify/Avvio executes
 * `onClose` hooks in LIFO (reverse registration) order, registering this hook
 * before background worker plugins ensures workers stop before SQLite closes.
 */
export function registerDatabaseCloseHook(
  app: FastifyInstance,
  database: Pick<DatabaseContext, "db" | "ownsConnection">,
  onDatabaseClosed?: (() => void) | undefined,
): void {
  if (database.ownsConnection) {
    app.addHook("onClose", async () => {
      closeDatabase(database.db);
      onDatabaseClosed?.();
    });
  }
}

/**
 * Initialize SQLite connection (if not injected), run pending migrations,
 * instantiate repositories, and attach graceful shutdown cleanup to Fastify.
 */
export function registerDatabase(
  app: FastifyInstance,
  options: RegisterDatabaseOptions,
): DatabaseContext {
  const ownsConnection = options.database === undefined;
  const db =
    options.database ??
    openDatabase(options.databasePath, {
      managedDataDir: options.managedDataDir,
    });

  db.pragma("foreign_keys = ON");
  runMigrations(db);

  if (options.registerCloseHook !== false) {
    registerDatabaseCloseHook(app, { db, ownsConnection }, options.onDatabaseClosed);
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
