import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const ALLOWED_HOSTS = new Set(["0.0.0.0", "127.0.0.1", "localhost", "::1"]);

const envDir = dirname(fileURLToPath(import.meta.url));
/** Repository root resolved from `apps/api/src/config` (or `apps/api/dist/config`). */
export const REPO_ROOT = resolve(envDir, "../../../..");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z
    .string()
    .trim()
    .min(1)
    .default("0.0.0.0")
    .refine((value) => ALLOWED_HOSTS.has(value), {
      message:
        "HOST must be a supported bind address (0.0.0.0, 127.0.0.1, localhost, or ::1)",
    }),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .optional(),
  APP_ORIGIN: z.url().default("http://127.0.0.1:5173"),
  OPENAI_API_KEY: z.string().min(1).optional(),
  OPENAI_REALTIME_MODEL: z
    .enum(["gpt-realtime-2.1", "gpt-realtime-2.1-mini"])
    .default("gpt-realtime-2.1"),
  OPENAI_REALTIME_FALLBACK_MODEL: z
    .enum(["gpt-realtime-2.1", "gpt-realtime-2.1-mini"])
    .default("gpt-realtime-2.1-mini"),
  DATABASE_PATH: z.string().trim().min(1).default("./data/mypersonaltutor.sqlite"),
});

export type AppEnvironment = z.infer<typeof envSchema>;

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
): AppEnvironment {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      field: issue.path.map(String).join(".") || "env",
      message: issue.message,
    }));
    throw new ConfigurationError(issues);
  }

  return result.data;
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
