import { chmodSync, existsSync, mkdirSync, statSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import path, { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const configDir = dirname(fileURLToPath(import.meta.url));

/**
 * Application installation / repository root resolved from the module location
 * (`apps/api/src/config` or `apps/api/dist/config`), independent of `process.cwd()`.
 */
export const REPO_ROOT = resolve(configDir, "../../../..");

/** Canonical alias for the read-only application root directory. */
export const APP_ROOT = REPO_ROOT;

export const DESKTOP_APP_DIR_NAME = "MyPersonalTutor";
export const LINUX_APP_DIR_NAME = "mypersonaltutor";
export const DEFAULT_DATABASE_FILENAME = "mypersonaltutor.sqlite";
export const REPO_LOCAL_DATABASE_PATH_DEFAULT = "./data/mypersonaltutor.sqlite";

export type DataDirectorySource =
  | "explicit_database_path"
  | "app_data_dir"
  | "desktop_default"
  | "repo_local_default";

export interface RuntimePathOptions {
  platform?: NodeJS.Platform | undefined;
  homedir?: string | undefined;
  env?: Record<string, string | undefined> | undefined;
  appRoot?: string | undefined;
}

export interface StoragePathInput {
  NODE_ENV: "development" | "test" | "production";
  IS_CLOUD_CONTAINER: boolean;
  APP_DATA_DIR?: string | undefined;
  DATABASE_PATH: string;
  DATABASE_PATH_EXPLICIT?: boolean | undefined;
}

export interface ResolvedStoragePaths {
  appRoot: string;
  dataDir: string | null;
  databasePath: string;
  /**
   * Non-null only when the SQLite file resides inside an application-managed
   * data directory (never set for custom `DATABASE_PATH` overrides).
   */
  managedDataDir: string | null;
  source: DataDirectorySource;
}

export interface EnsureManagedDataDirectoryResult {
  created: boolean;
  path: string;
}

const WINDOWS_DRIVE_ABSOLUTE_PATTERN = /^[A-Za-z]:[\\/]/;
const WINDOWS_UNC_ABSOLUTE_PATTERN = /^\\\\[^\\/]+[\\/][^\\/]+/;

function getPathApi(platform: NodeJS.Platform): typeof path.posix | typeof path.win32 {
  return platform === "win32" ? path.win32 : path.posix;
}

/**
 * Check whether `candidate` is a true absolute path for the target platform.
 * Rejects drive-relative Windows paths like `\data` that depend on the current drive.
 */
export function isAbsolutePathForPlatform(
  candidate: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === "win32") {
    return (
      WINDOWS_DRIVE_ABSOLUTE_PATTERN.test(candidate) ||
      WINDOWS_UNC_ABSOLUTE_PATTERN.test(candidate)
    );
  }
  return path.posix.isAbsolute(candidate);
}

/**
 * Resolve the platform-standard per-user data directory for desktop production runs.
 * Deterministic when `platform`, `homedir`, and `env` are injected.
 */
export function resolvePlatformDataDir(
  options: Pick<RuntimePathOptions, "platform" | "homedir" | "env"> = {},
): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = (options.homedir ?? osHomedir()).trim();

  if (platform === "darwin") {
    if (!home) {
      throw new Error(
        "Cannot resolve macOS Application Support directory because home directory is unavailable",
      );
    }
    return path.posix.normalize(
      path.posix.join(home, "Library", "Application Support", DESKTOP_APP_DIR_NAME),
    );
  }

  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData && isAbsolutePathForPlatform(localAppData, "win32")) {
      return path.win32.normalize(
        path.win32.join(localAppData, DESKTOP_APP_DIR_NAME),
      );
    }
    if (!home) {
      throw new Error(
        "Cannot resolve Windows local application data directory because LOCALAPPDATA and home directory are unavailable",
      );
    }
    return path.win32.normalize(
      path.win32.join(home, "AppData", "Local", DESKTOP_APP_DIR_NAME),
    );
  }

  const xdgDataHome = env.XDG_DATA_HOME?.trim();
  if (xdgDataHome && isAbsolutePathForPlatform(xdgDataHome, "linux")) {
    return path.posix.normalize(
      path.posix.join(xdgDataHome, LINUX_APP_DIR_NAME),
    );
  }

  if (!home) {
    throw new Error(
      "Cannot resolve Linux XDG data directory because XDG_DATA_HOME and home directory are unavailable",
    );
  }

  return path.posix.normalize(
    path.posix.join(home, ".local", "share", LINUX_APP_DIR_NAME),
  );
}

/**
 * Resolve the effective application root, data directory, and SQLite database path
 * following the canonical precedence order:
 * 1. Explicit `DATABASE_PATH` (highest priority; preserves `:memory:`, absolute paths,
 *    and relative paths resolved from `appRoot`).
 * 2. Explicit `APP_DATA_DIR` (absolute directory path + `mypersonaltutor.sqlite`).
 * 3. Desktop production default (`NODE_ENV === "production"` and not `K_SERVICE`).
 * 4. Development, test, and verified `K_SERVICE` container default (`appRoot/data/mypersonaltutor.sqlite`).
 */
export function resolveRuntimeStoragePaths(
  input: StoragePathInput,
  options: RuntimePathOptions = {},
): ResolvedStoragePaths {
  const platform = options.platform ?? process.platform;
  const pathApi = getPathApi(platform);
  const appRoot = options.appRoot ?? APP_ROOT;

  const isExplicitDatabasePath =
    input.DATABASE_PATH_EXPLICIT ??
    (input.DATABASE_PATH !== REPO_LOCAL_DATABASE_PATH_DEFAULT);

  if (isExplicitDatabasePath) {
    if (input.DATABASE_PATH === ":memory:") {
      return {
        appRoot,
        dataDir: null,
        databasePath: ":memory:",
        managedDataDir: null,
        source: "explicit_database_path",
      };
    }

    const databasePath = isAbsolutePathForPlatform(input.DATABASE_PATH, platform)
      ? pathApi.normalize(input.DATABASE_PATH)
      : pathApi.resolve(appRoot, input.DATABASE_PATH);

    return {
      appRoot,
      dataDir: pathApi.dirname(databasePath),
      databasePath,
      managedDataDir: null,
      source: "explicit_database_path",
    };
  }

  if (input.APP_DATA_DIR !== undefined) {
    const dataDir = pathApi.normalize(input.APP_DATA_DIR);
    return {
      appRoot,
      dataDir,
      databasePath: pathApi.join(dataDir, DEFAULT_DATABASE_FILENAME),
      managedDataDir: dataDir,
      source: "app_data_dir",
    };
  }

  if (input.NODE_ENV === "production" && !input.IS_CLOUD_CONTAINER) {
    const dataDir = resolvePlatformDataDir({
      platform,
      homedir: options.homedir,
      env: options.env,
    });
    return {
      appRoot,
      dataDir,
      databasePath: pathApi.join(dataDir, DEFAULT_DATABASE_FILENAME),
      managedDataDir: dataDir,
      source: "desktop_default",
    };
  }

  const dataDir = pathApi.resolve(appRoot, "data");
  return {
    appRoot,
    dataDir,
    databasePath: pathApi.join(dataDir, DEFAULT_DATABASE_FILENAME),
    managedDataDir: dataDir,
    source: "repo_local_default",
  };
}

/**
 * Create an application-managed data directory if missing.
 * On POSIX systems, newly created managed directories receive restrictive `0700`
 * permissions. Pre-existing directories are never weakened or re-chmodded.
 * On Windows, directory security relies on OS per-user profile ACLs.
 */
export function ensureManagedDataDirectory(
  dirPath: string,
  options: { platform?: NodeJS.Platform | undefined } = {},
): EnsureManagedDataDirectoryResult {
  const platform = options.platform ?? process.platform;

  if (existsSync(dirPath)) {
    const stats = statSync(dirPath);
    if (!stats.isDirectory()) {
      throw new Error(
        `Configured application data path is not a directory: ${dirPath}`,
      );
    }
    return { created: false, path: dirPath };
  }

  if (platform === "win32") {
    mkdirSync(dirPath, { recursive: true });
    return { created: true, path: dirPath };
  }

  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  chmodSync(dirPath, 0o700);
  return { created: true, path: dirPath };
}
