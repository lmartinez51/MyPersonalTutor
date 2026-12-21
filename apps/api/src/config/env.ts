import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import {
  APP_ROOT,
  isAbsolutePathForPlatform,
  REPO_LOCAL_DATABASE_PATH_DEFAULT,
  REPO_ROOT,
  resolveRuntimeStoragePaths,
  type RuntimePathOptions,
} from "./paths.js";

export { APP_ROOT, REPO_ROOT } from "./paths.js";

const ALLOWED_HOSTS = new Set(["0.0.0.0", "127.0.0.1", "localhost", "::1"]);
const ALLOWED_ORIGIN_PROTOCOLS = new Set(["http:", "https:"]);

function emptyToUndefined(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/**
 * Parse and normalize an HTTP(S) URL or origin string to its canonical origin
 * (`scheme://host[:port]`). Returns `null` if invalid or using a disallowed scheme.
 */
export function normalizeOriginUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (!ALLOWED_ORIGIN_PROTOCOLS.has(parsed.protocol)) {
      return null;
    }
    if (parsed.origin === "null") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Parse a browser `Origin` request header strictly. Unlike general URLs, a valid
 * `Origin` header must contain only `scheme://host[:port]` with no path, query,
 * fragment, or credentials.
 */
export function parseStrictOriginHeader(raw: string): string | null {
  const trimmed = raw.trim();
  const normalized = normalizeOriginUrl(trimmed);
  if (normalized === null || normalized !== trimmed) {
    return null;
  }
  return normalized;
}

/** Detect Google Cloud Run / AI Studio container runtime via verified `K_SERVICE` marker. */
export function isCloudContainerEnvironment(
  source: Record<string, string | undefined> = process.env,
): boolean {
  return emptyToUndefined(source.K_SERVICE) !== undefined;
}

function defaultLocalOrigin(host: string, port: number): string {
  if (host === "localhost") {
    return `http://localhost:${port}`;
  }
  if (host === "::1") {
    return `http://[::1]:${port}`;
  }
  return `http://127.0.0.1:${port}`;
}

const originUrlSchema = z
  .string()
  .trim()
  .min(1)
  .transform((value, ctx) => {
    const normalized = normalizeOriginUrl(value);
    if (normalized === null) {
      ctx.addIssue({
        code: "custom",
        message: "Must be a valid http:// or https:// URL origin",
      });
      return z.NEVER;
    }
    return normalized;
  });

function createRawEnvSchema(platform: NodeJS.Platform) {
  return z.object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    HOST: z
      .string()
      .trim()
      .min(1)
      .refine((value) => ALLOWED_HOSTS.has(value), {
        message:
          "HOST must be a supported bind address (0.0.0.0, 127.0.0.1, localhost, or ::1)",
      })
      .optional(),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .optional(),
    APP_ORIGIN: originUrlSchema.optional(),
    APP_URL: originUrlSchema.optional(),
    K_SERVICE: z.string().trim().min(1).optional(),
    OPENAI_API_KEY: z.string().min(1).optional(),
    OPENAI_REALTIME_MODEL: z
      .enum(["gpt-realtime-2.1", "gpt-realtime-2.1-mini"])
      .default("gpt-realtime-2.1"),
    OPENAI_REALTIME_FALLBACK_MODEL: z
      .enum(["gpt-realtime-2.1", "gpt-realtime-2.1-mini"])
      .default("gpt-realtime-2.1-mini"),
    OPENAI_LEARNING_ANALYSIS_MODEL: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[A-Za-z0-9._:-]+$/, {
        message: "Must be a valid OpenAI model identifier",
      })
      .default("gpt-6-luna"),
    APP_DATA_DIR: z
      .string()
      .trim()
      .min(1)
      .refine((value) => !value.includes("\0"), {
        message: "APP_DATA_DIR must not contain null bytes",
      })
      .refine((value) => value !== ":memory:", {
        message: "APP_DATA_DIR must be a filesystem directory path, not :memory:",
      })
      .refine((value) => isAbsolutePathForPlatform(value, platform), {
        message:
          "APP_DATA_DIR must be an absolute directory path independent of the working directory",
      })
      .optional(),
    DATABASE_PATH: z
      .string()
      .trim()
      .min(1)
      .refine((value) => !value.includes("\0"), {
        message: "DATABASE_PATH must not contain null bytes",
      })
      .optional(),
  });
}

export interface AppEnvironment {
  NODE_ENV: "development" | "test" | "production";
  HOST: string;
  PORT: number;
  LOG_LEVEL?: "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent" | undefined;
  APP_ORIGIN: string;
  APP_URL?: string | undefined;
  IS_CLOUD_CONTAINER: boolean;
  OPENAI_API_KEY?: string | undefined;
  OPENAI_REALTIME_MODEL: "gpt-realtime-2.1" | "gpt-realtime-2.1-mini";
  OPENAI_REALTIME_FALLBACK_MODEL: "gpt-realtime-2.1" | "gpt-realtime-2.1-mini";
  OPENAI_LEARNING_ANALYSIS_MODEL: string;
  APP_DATA_DIR?: string | undefined;
  DATABASE_PATH: string;
  DATABASE_PATH_EXPLICIT?: boolean | undefined;
}

export interface ConfigurationIssue {
  field: string;
  message: string;
}

/** Raised when environment variables fail runtime schema validation. */
export class ConfigurationError extends Error {
  readonly issues: ConfigurationIssue[];

  constructor(issues: ConfigurationIssue[]) {
    const details = issues
      .map((issue) => `${issue.field}: ${issue.message}`)
      .join("\n");
    super(`Invalid environment configuration:\n${details}`);
    this.name = "ConfigurationError";
    this.issues = issues;
  }
}

/** Validate and normalize process environment variables without exposing secret values. */
export function parseEnv(
  source: Record<string, string | undefined> = process.env,
  runtimeOptions: RuntimePathOptions = {},
): AppEnvironment {
  const platform = runtimeOptions.platform ?? process.platform;
  const cleaned: Record<string, string | undefined> = {
    NODE_ENV: emptyToUndefined(source.NODE_ENV),
    HOST: emptyToUndefined(source.HOST),
    PORT: emptyToUndefined(source.PORT),
    LOG_LEVEL: emptyToUndefined(source.LOG_LEVEL),
    APP_ORIGIN: emptyToUndefined(source.APP_ORIGIN),
    APP_URL: emptyToUndefined(source.APP_URL),
    K_SERVICE: emptyToUndefined(source.K_SERVICE),
    OPENAI_API_KEY: emptyToUndefined(source.OPENAI_API_KEY),
    OPENAI_REALTIME_MODEL: emptyToUndefined(source.OPENAI_REALTIME_MODEL),
    OPENAI_REALTIME_FALLBACK_MODEL: emptyToUndefined(
      source.OPENAI_REALTIME_FALLBACK_MODEL,
    ),
    OPENAI_LEARNING_ANALYSIS_MODEL: emptyToUndefined(
      source.OPENAI_LEARNING_ANALYSIS_MODEL,
    ),
    APP_DATA_DIR: emptyToUndefined(source.APP_DATA_DIR),
    DATABASE_PATH: emptyToUndefined(source.DATABASE_PATH),
  };

  const result = createRawEnvSchema(platform).safeParse(cleaned);

  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      field: issue.path.map(String).join(".") || "env",
      message: issue.message,
    }));
    throw new ConfigurationError(issues);
  }

  const isCloudContainer = result.data.K_SERVICE !== undefined;
  const resolvedHost =
    result.data.HOST ?? (isCloudContainer ? "0.0.0.0" : "127.0.0.1");
  const resolvedOrigin =
    result.data.APP_ORIGIN ??
    result.data.APP_URL ??
    defaultLocalOrigin(resolvedHost, result.data.PORT);

  const explicitDatabasePath = result.data.DATABASE_PATH;
  const databasePathExplicit = explicitDatabasePath !== undefined;

  let databasePath = explicitDatabasePath ?? REPO_LOCAL_DATABASE_PATH_DEFAULT;

  if (!databasePathExplicit) {
    const usesPortablePath =
      result.data.APP_DATA_DIR !== undefined ||
      (result.data.NODE_ENV === "production" && !isCloudContainer);

    if (usesPortablePath) {
      try {
        const storage = resolveRuntimeStoragePaths(
          {
            NODE_ENV: result.data.NODE_ENV,
            IS_CLOUD_CONTAINER: isCloudContainer,
            APP_DATA_DIR: result.data.APP_DATA_DIR,
            DATABASE_PATH: REPO_LOCAL_DATABASE_PATH_DEFAULT,
            DATABASE_PATH_EXPLICIT: false,
          },
          {
            platform,
            homedir: runtimeOptions.homedir,
            env: runtimeOptions.env ?? source,
            appRoot: runtimeOptions.appRoot ?? APP_ROOT,
          },
        );
        databasePath = storage.databasePath;
      } catch (error) {
        throw new ConfigurationError([
          {
            field: "APP_DATA_DIR",
            message:
              error instanceof Error
                ? error.message
                : "Unable to resolve application data directory",
          },
        ]);
      }
    }
  }

  return {
    NODE_ENV: result.data.NODE_ENV,
    HOST: resolvedHost,
    PORT: result.data.PORT,
    LOG_LEVEL: result.data.LOG_LEVEL,
    APP_ORIGIN: resolvedOrigin,
    APP_URL: result.data.APP_URL,
    IS_CLOUD_CONTAINER: isCloudContainer,
    OPENAI_API_KEY: result.data.OPENAI_API_KEY,
    OPENAI_REALTIME_MODEL: result.data.OPENAI_REALTIME_MODEL,
    OPENAI_REALTIME_FALLBACK_MODEL: result.data.OPENAI_REALTIME_FALLBACK_MODEL,
    OPENAI_LEARNING_ANALYSIS_MODEL: result.data.OPENAI_LEARNING_ANALYSIS_MODEL,
    APP_DATA_DIR: result.data.APP_DATA_DIR,
    DATABASE_PATH: databasePath,
    DATABASE_PATH_EXPLICIT: databasePathExplicit,
  };
}

/**
 * Resolve the explicit allowlist of browser origins accepted by privileged routes.
 * Locally, only the effective `APP_ORIGIN` is permitted. In a verified cloud
 * preview container (`K_SERVICE` + `APP_URL`), the platform preview origin is
 * also included alongside an explicitly configured `APP_ORIGIN`.
 */
export function resolveAllowedOrigins(env: AppEnvironment): string[] {
  const origins = [env.APP_ORIGIN];
  if (
    env.IS_CLOUD_CONTAINER &&
    env.APP_URL &&
    !origins.includes(env.APP_URL)
  ) {
    origins.push(env.APP_URL);
  }
  return origins;
}

/** Resolve relative SQLite paths from the repository root while preserving `:memory:`. */
export function resolveDatabasePath(
  databasePath: string,
  baseDir: string = REPO_ROOT,
): string {
  if (databasePath === ":memory:") {
    return databasePath;
  }
  return isAbsolute(databasePath) ? databasePath : resolve(baseDir, databasePath);
}

/** Determine the active Pino log level from explicit config or `NODE_ENV`. */
export function resolveLogLevel(env: AppEnvironment): string {
  if (env.LOG_LEVEL) {
    return env.LOG_LEVEL;
  }
  if (env.NODE_ENV === "production") {
    return "info";
  }
  if (env.NODE_ENV === "test") {
    return "silent";
  }
  return "debug";
}
