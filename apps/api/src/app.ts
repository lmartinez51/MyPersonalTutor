import Fastify, { type FastifyInstance } from "fastify";
import {
  parseEnv,
  resolveDatabasePath,
  resolveLogLevel,
  type AppEnvironment,
} from "./config/env.js";
import { closeDatabase, type SqliteDatabase } from "./database/connection.js";
import { registerDatabase } from "./plugins/database.js";
import { registerErrorHandler } from "./plugins/error-handler.js";
import { registerRoutes } from "./routes/index.js";

export const SERVICE_NAME = "mypersonaltutor-api";
export const SERVICE_VERSION = "0.1.0";

export interface BuildAppOptions {
  env?: AppEnvironment | undefined;
  databasePath?: string | undefined;
  database?: SqliteDatabase | undefined;
  logger?: boolean | undefined;
}

/** Build and wire the Fastify API instance with config, logging, DB, error handling, and routes. */
export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const env = options.env ?? parseEnv(process.env);
  const databasePath =
    options.databasePath ?? resolveDatabasePath(env.DATABASE_PATH);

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
          ],
        };

  const app = Fastify({
    logger: loggerConfig,
  });

  const database = registerDatabase(app, {
    databasePath,
    database: options.database,
  });

  try {
    registerErrorHandler(app);
    registerRoutes(app, {
      database,
      serviceName: SERVICE_NAME,
      serviceVersion: SERVICE_VERSION,
    });
  } catch (error) {
    if (database.ownsConnection) {
      closeDatabase(database.db);
    }
    throw error;
  }

  return app;
}
