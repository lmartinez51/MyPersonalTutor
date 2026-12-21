import Fastify, { type FastifyInstance } from "fastify";
import {
  parseEnv,
  resolveAllowedOrigins,
  resolveLogLevel,
  type AppEnvironment,
} from "./config/env.js";
import {
  resolveRuntimeStoragePaths,
  type RuntimePathOptions,
} from "./config/paths.js";
import { closeDatabase, type SqliteDatabase } from "./database/connection.js";
import { registerDatabase } from "./plugins/database.js";
import { registerErrorHandler } from "./plugins/error-handler.js";
import {
  registerStaticWeb,
  verifyStaticWebAssets,
} from "./plugins/static-web.js";
import { OpenAILearningAnalysisClient } from "./modules/analysis/openai-learning-analysis.client.js";
import type { LearningAnalysisProvider } from "./modules/analysis/types.js";
import { registerSessionLearningAnalysisWorker } from "./modules/analysis/worker.js";
import {
  LocalDataMutationBarrier,
  registerLocalDataMutationBarrier,
} from "./modules/data/mutation-barrier.js";
import { LearningIntelligenceService } from "./modules/intelligence/service.js";
import { ClientSecretService } from "./modules/realtime/client-secret.service.js";
import type { RealtimeClientSecretProvider } from "./modules/realtime/types.js";
import { registerSessionRecoveryWorker } from "./modules/sessions/recovery-worker.js";
import { registerRoutes } from "./routes/index.js";

export const SERVICE_NAME = "mypersonaltutor-api";
export const SERVICE_VERSION = "0.1.0";

export interface BuildAppOptions {
  env?: AppEnvironment | undefined;
  databasePath?: string | undefined;
  managedDataDir?: string | null | undefined;
  runtimePaths?: RuntimePathOptions | undefined;
  database?: SqliteDatabase | undefined;
  logger?: boolean | undefined;
  realtimeProvider?: RealtimeClientSecretProvider | undefined;
  learningAnalysisProvider?: LearningAnalysisProvider | null | undefined;
  learningIntelligenceService?: LearningIntelligenceService | undefined;
  nowProvider?: (() => Date) | undefined;
  dataMutationBarrier?: LocalDataMutationBarrier | undefined;
  requireStaticWeb?: boolean | undefined;
  staticWebDistDir?: string | undefined;
  onDatabaseClosed?: (() => void) | undefined;
}

/** Build and wire the Fastify API instance with config, logging, DB, error handling, and routes. */
export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const env = options.env ?? parseEnv(process.env, options.runtimePaths);

  if (options.requireStaticWeb) {
    verifyStaticWebAssets(options.staticWebDistDir);
  }

  const storagePaths =
    options.databasePath !== undefined
      ? null
      : resolveRuntimeStoragePaths(env, options.runtimePaths);
  const databasePath = options.databasePath ?? storagePaths!.databasePath;
  const managedDataDir =
    options.managedDataDir !== undefined
      ? options.managedDataDir
      : (storagePaths?.managedDataDir ?? null);

  const loggerConfig =
    options.logger === false
      ? false
      : {
          level: resolveLogLevel(env),
          redact: [
            "req.headers.authorization",
            "req.headers.cookie",
            "res.headers.set-cookie",
            "*.openaiApiKey",
            "*.apiKey",
            "*.clientSecret",
            "*.transcript",
            "*.transcriptPayload",
            "*.transcript_payload",
          ],
        };

  const app = Fastify({
    logger: loggerConfig,
  });

  // Register the owned SQLite onClose hook first: Fastify/Avvio runs onClose
  // hooks in LIFO (reverse registration) order, so workers registered below
  // stop before the owned SQLite connection closes.
  const database = registerDatabase(app, {
    databasePath,
    database: options.database,
    nowProvider: options.nowProvider,
    managedDataDir,
    onDatabaseClosed: options.onDatabaseClosed,
  });

  try {
    registerErrorHandler(app);
    registerLocalDataMutationBarrier(app, options.dataMutationBarrier);
    registerSessionRecoveryWorker(app, {
      sessions: database.sessions,
    });

    const learningAnalysisProvider: LearningAnalysisProvider | null =
      options.learningAnalysisProvider !== undefined
        ? options.learningAnalysisProvider
        : env.OPENAI_API_KEY
          ? new OpenAILearningAnalysisClient({
              apiKey: env.OPENAI_API_KEY,
              model: env.OPENAI_LEARNING_ANALYSIS_MODEL,
            })
          : null;

    const analysisWorker = registerSessionLearningAnalysisWorker(app, {
      jobs: database.sessionAnalysisJobs,
      observations: database.observations,
      provider: learningAnalysisProvider,
    });

    const learningIntelligenceService =
      options.learningIntelligenceService ??
      new LearningIntelligenceService({
        learners: database.learners,
        learningPaths: database.learningPaths,
        intelligence: database.learningIntelligence,
        nowProvider: options.nowProvider,
      });

    const clientSecretService = new ClientSecretService({
      learners: database.learners,
      learningPaths: database.learningPaths,
      learningIntelligence: learningIntelligenceService,
      onLearningContextFallback: (event) => {
        app.log.warn(
          {
            event: "learning_intelligence_context_fallback",
            learnerId: event.learnerId,
            learningPathId: event.learningPathId,
            errorType: event.errorType,
          },
          "Falling back to baseline tutor instructions because optional learning intelligence could not be loaded",
        );
      },
      defaultModel: env.OPENAI_REALTIME_MODEL,
      openAiApiKey: env.OPENAI_API_KEY,
      realtimeProvider: options.realtimeProvider,
    });
    registerRoutes(app, {
      database,
      serviceName: SERVICE_NAME,
      serviceVersion: SERVICE_VERSION,
      allowedOrigins: resolveAllowedOrigins(env),
      learningIntelligenceService,
      clientSecretService,
      analysisWorker,
    });
    registerStaticWeb(app, {
      distDir: options.staticWebDistDir,
      required: options.requireStaticWeb,
    });
  } catch (error) {
    if (database.ownsConnection) {
      closeDatabase(database.db);
    }
    throw error;
  }

  return app;
}
