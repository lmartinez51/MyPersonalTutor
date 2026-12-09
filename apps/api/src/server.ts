import { resolve } from "node:path";
import { loadEnvFile } from "node:process";
import { buildApp } from "./app.js";
import {
  ConfigurationError,
  parseEnv,
  REPO_ROOT,
  resolveDatabasePath,
} from "./config/env.js";

// Load the repository-root .env for local development. Environment variables
// supplied by the host take precedence. Missing .env is valid in all environments.
try {
  loadEnvFile(resolve(REPO_ROOT, ".env"));
} catch (error) {
  if (
    !(error instanceof Error) ||
    !("code" in error) ||
    error.code !== "ENOENT"
  ) {
    throw error;
  }
}

async function startServer(): Promise<void> {
  let env;
  try {
    env = parseEnv(process.env);
  } catch (error) {
    if (error instanceof ConfigurationError) {
      console.error(error.message);
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  const databasePath = resolveDatabasePath(env.DATABASE_PATH);
  const app = buildApp({ env, databasePath });

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    app.log.info({ signal }, "Shutting down MyPersonalTutor API");
    try {
      await app.close();
    } catch (error) {
      app.log.error({ err: error }, "Error during API shutdown");
      process.exitCode = 1;
    }
  };

  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  try {
    await app.listen({ host: env.HOST, port: env.PORT });
  } catch (error) {
    app.log.error({ err: error }, "Failed to start MyPersonalTutor API");
    await app.close().catch(() => undefined);
    process.exitCode = 1;
  }
}

await startServer();
