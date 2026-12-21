import { resolve } from "node:path";
import { loadEnvFile } from "node:process";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import {
  ConfigurationError,
  parseEnv,
  type AppEnvironment,
} from "./config/env.js";
import {
  APP_ROOT,
  resolveRuntimeStoragePaths,
  type ResolvedStoragePaths,
} from "./config/paths.js";
import { StaticWebAssetsError } from "./plugins/static-web.js";
import type { LearningAnalysisProvider } from "./modules/analysis/types.js";

export type DefaultNodeEnv = "development" | "production";

export interface LoadDevelopmentEnvFileOptions {
  env?: Record<string, string | undefined> | undefined;
  defaultNodeEnv?: DefaultNodeEnv | undefined;
  appRoot?: string | undefined;
  envFilePath?: string | undefined;
  loadFile?: ((filePath: string) => void) | undefined;
}

export interface LoadDevelopmentEnvFileResult {
  loaded: boolean;
  path: string;
  skippedReason?: "production_mode" | "missing_file" | undefined;
}

/**
 * Load repository-root `.env` only outside production mode.
 * Desktop production runs rely solely on launcher-provided environment variables
 * and never read or write a plaintext `.env` file.
 */
export function loadDevelopmentEnvFile(
  options: LoadDevelopmentEnvFileOptions = {},
): LoadDevelopmentEnvFileResult {
  const sourceEnv = options.env ?? process.env;
  const effectiveNodeEnv =
    sourceEnv.NODE_ENV?.trim() || options.defaultNodeEnv || "development";
  const envFilePath =
    options.envFilePath ?? resolve(options.appRoot ?? APP_ROOT, ".env");

  if (effectiveNodeEnv === "production") {
    return {
      loaded: false,
      path: envFilePath,
      skippedReason: "production_mode",
    };
  }

  const loader = options.loadFile ?? loadEnvFile;
  try {
    loader(envFilePath);
    return {
      loaded: true,
      path: envFilePath,
    };
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return {
        loaded: false,
        path: envFilePath,
        skippedReason: "missing_file",
      };
    }
    throw error;
  }
}

export function formatLocalAddress(host: string, port: number): string {
  if (host === "::1") {
    return `http://[::1]:${port}`;
  }
  return `http://${host}:${port}`;
}

export interface FormattedListenError {
  isAddressInUse: boolean;
  address: string;
  message: string;
}

/**
 * Produce an actionable startup diagnostic for listen failures without killing
 * other processes, writing lock files, or silently switching ports.
 */
export function formatStartupListenError(
  error: unknown,
  host: string,
  port: number,
): FormattedListenError {
  const address = formatLocalAddress(host, port);
  const code =
    error instanceof Error && "code" in error
      ? (error as NodeJS.ErrnoException).code
      : undefined;

  if (code === "EADDRINUSE") {
    return {
      isAddressInUse: true,
      address,
      message: `Cannot start MyPersonalTutor at ${address} because port ${port} is already in use. Another MyPersonalTutor instance or local process may already be running on this address. Check whether MyPersonalTutor is already open, or stop the conflicting process or choose another PORT before restarting.`,
    };
  }

  return {
    isAddressInUse: false,
    address,
    message: `Failed to start MyPersonalTutor API at ${address}`,
  };
}

/** Return the OS shutdown signals that should trigger graceful server shutdown. */
export function getShutdownSignals(
  platform: NodeJS.Platform = process.platform,
): NodeJS.Signals[] {
  if (platform === "win32") {
    return ["SIGINT", "SIGTERM", "SIGBREAK"];
  }
  return ["SIGINT", "SIGTERM"];
}

export interface GracefulShutdownController {
  readonly isShuttingDown: boolean;
  shutdown(signal: NodeJS.Signals): Promise<void>;
}

/**
 * Create an idempotent graceful-shutdown controller around Fastify's `app.close()`
 * without calling immediate `process.exit()` or duplicating worker cleanup.
 */
export function createGracefulShutdownController(
  app: Pick<FastifyInstance, "close" | "log">,
  options: {
    onShutdownError?: ((error: unknown) => void) | undefined;
  } = {},
): GracefulShutdownController {
  let inFlight: Promise<void> | null = null;

  return {
    get isShuttingDown(): boolean {
      return inFlight !== null;
    },
    shutdown(signal: NodeJS.Signals): Promise<void> {
      if (inFlight !== null) {
        return inFlight;
      }

      app.log.info({ signal }, "Shutting down MyPersonalTutor API");
      inFlight = (async () => {
        try {
          await app.close();
        } catch (error) {
          app.log.error({ err: error }, "Error during API shutdown");
          options.onShutdownError?.(error);
        }
      })();

      return inFlight;
    },
  };
}

export interface StartApiServerOptions {
  defaultNodeEnv?: DefaultNodeEnv | undefined;
  sourceEnv?: Record<string, string | undefined> | undefined;
  appRoot?: string | undefined;
  staticWebDistDir?: string | undefined;
  platform?: NodeJS.Platform | undefined;
  homedir?: string | undefined;
  registerSignals?: boolean | undefined;
  logger?: boolean | undefined;
  loadFile?: ((filePath: string) => void) | undefined;
  onErrorMessage?: ((message: string) => void) | undefined;
  setExitCode?: boolean | undefined;
  learningAnalysisProvider?: LearningAnalysisProvider | null | undefined;
  nowProvider?: (() => Date) | undefined;
}

export interface StartApiServerResult {
  started: boolean;
  app?: FastifyInstance | undefined;
  env?: AppEnvironment | undefined;
  storage?: ResolvedStoragePaths | undefined;
  error?: unknown;
  errorMessage?: string | undefined;
}

/**
 * Full runtime startup orchestration shared by development (`src/server.ts`)
 * and production (`src/start-production.ts`) entry points.
 */
export async function startApiServer(
  options: StartApiServerOptions = {},
): Promise<StartApiServerResult> {
  const defaultNodeEnv = options.defaultNodeEnv ?? "development";
  const baseEnv = options.sourceEnv ?? process.env;
  const appRoot = options.appRoot ?? APP_ROOT;
  const platform = options.platform ?? process.platform;
  const reportError = options.onErrorMessage ?? ((msg: string) => console.error(msg));
  const shouldSetExitCode = options.setExitCode !== false;

  loadDevelopmentEnvFile({
    env: baseEnv,
    defaultNodeEnv,
    appRoot,
    loadFile: options.loadFile,
  });

  const effectiveEnv: Record<string, string | undefined> = {
    ...baseEnv,
    NODE_ENV: baseEnv.NODE_ENV?.trim() || defaultNodeEnv,
  };

  let env: AppEnvironment;
  try {
    env = parseEnv(effectiveEnv, {
      platform,
      homedir: options.homedir,
      env: effectiveEnv,
      appRoot,
    });
  } catch (error) {
    if (error instanceof ConfigurationError) {
      reportError(error.message);
      if (shouldSetExitCode) {
        process.exitCode = 1;
      }
      return {
        started: false,
        error,
        errorMessage: error.message,
      };
    }
    throw error;
  }

  const storage = resolveRuntimeStoragePaths(env, {
    platform,
    homedir: options.homedir,
    env: effectiveEnv,
    appRoot,
  });

  let app: FastifyInstance;
  try {
    app = buildApp({
      env,
      databasePath: storage.databasePath,
      managedDataDir: storage.managedDataDir,
      requireStaticWeb: env.NODE_ENV === "production",
      staticWebDistDir: options.staticWebDistDir,
      logger: options.logger,
      learningAnalysisProvider: options.learningAnalysisProvider,
      nowProvider: options.nowProvider,
    });
  } catch (error) {
    if (error instanceof StaticWebAssetsError) {
      reportError(error.message);
      if (shouldSetExitCode) {
        process.exitCode = 1;
      }
      return {
        started: false,
        env,
        storage,
        error,
        errorMessage: error.message,
      };
    }
    throw error;
  }

  const shutdownController = createGracefulShutdownController(app, {
    onShutdownError: () => {
      if (shouldSetExitCode) {
        process.exitCode = 1;
      }
    },
  });

  const registeredListeners: Array<{
    signal: NodeJS.Signals;
    listener: () => void;
  }> = [];

  const detachSignalListeners = (): void => {
    for (const { signal, listener } of registeredListeners) {
      process.off(signal, listener);
    }
    registeredListeners.length = 0;
  };

  if (options.registerSignals !== false) {
    for (const signal of getShutdownSignals(platform)) {
      const listener = () => {
        void shutdownController.shutdown(signal);
      };
      process.on(signal, listener);
      registeredListeners.push({ signal, listener });
    }
    app.addHook("onClose", async () => {
      detachSignalListeners();
    });
  }

  try {
    await app.listen({ host: env.HOST, port: env.PORT });
    return {
      started: true,
      app,
      env,
      storage,
    };
  } catch (error) {
    detachSignalListeners();
    const formatted = formatStartupListenError(error, env.HOST, env.PORT);
    app.log.error(
      { err: error, address: formatted.address },
      formatted.message,
    );
    if (formatted.isAddressInUse) {
      reportError(formatted.message);
    }
    await app.close().catch(() => undefined);
    if (shouldSetExitCode) {
      process.exitCode = 1;
    }
    return {
      started: false,
      env,
      storage,
      error,
      errorMessage: formatted.message,
    };
  }
}
