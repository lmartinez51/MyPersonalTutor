import { accessSync, constants, existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import type { FastifyInstance } from "fastify";
import { APP_ROOT } from "../config/paths.js";

export const DEFAULT_STATIC_WEB_DIST_DIR = resolve(APP_ROOT, "apps/web/dist");

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

export interface StaticWebOptions {
  distDir?: string | undefined;
  required?: boolean | undefined;
}

export class StaticWebAssetsError extends Error {
  readonly distDir: string;
  readonly indexPath: string;

  constructor(distDir: string, indexPath: string, reason: string) {
    super(
      `Production web assets are not available at "${indexPath}" (${reason}). Run "npm run build" before starting the production server.`,
    );
    this.name = "StaticWebAssetsError";
    this.distDir = distDir;
    this.indexPath = indexPath;
  }
}

function getMimeType(filePath: string): string {
  return MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

function isFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Verify that the built frontend entrypoint (`index.html`) exists and is readable.
 * Throws `StaticWebAssetsError` with actionable remediation if unavailable.
 */
export function verifyStaticWebAssets(
  distDir: string = DEFAULT_STATIC_WEB_DIST_DIR,
): { distDir: string; indexPath: string } {
  const resolvedDistDir = resolve(distDir);
  const indexPath = resolve(resolvedDistDir, "index.html");

  if (!existsSync(indexPath)) {
    throw new StaticWebAssetsError(resolvedDistDir, indexPath, "file not found");
  }

  if (!isFile(indexPath)) {
    throw new StaticWebAssetsError(
      resolvedDistDir,
      indexPath,
      "path is not a regular file",
    );
  }

  try {
    accessSync(indexPath, constants.R_OK);
  } catch {
    throw new StaticWebAssetsError(
      resolvedDistDir,
      indexPath,
      "file is not readable",
    );
  }

  return { distDir: resolvedDistDir, indexPath };
}

/**
 * Serve the built Vite frontend (`apps/web/dist`) from Fastify on the single
 * local/container port while leaving `/api/*` untouched.
 */
export function registerStaticWeb(
  app: FastifyInstance,
  distDirOrOptions: string | StaticWebOptions = DEFAULT_STATIC_WEB_DIST_DIR,
): void {
  const options: StaticWebOptions =
    typeof distDirOrOptions === "string"
      ? { distDir: distDirOrOptions }
      : distDirOrOptions;

  const distDir = resolve(options.distDir ?? DEFAULT_STATIC_WEB_DIST_DIR);
  const indexPath = resolve(distDir, "index.html");

  if (options.required) {
    verifyStaticWebAssets(distDir);
  } else if (!existsSync(indexPath) || !isFile(indexPath)) {
    return;
  }

  const distPrefix = distDir.endsWith(sep) ? distDir : `${distDir}${sep}`;

  async function servePath(requestPath: string) {
    const cleanPath = decodeURIComponent(requestPath.split("?")[0] ?? "/");
    const relativePath = cleanPath.replace(/^\/+/, "");
    const candidate = resolve(distDir, relativePath || "index.html");

    if (
      (candidate === distDir || candidate.startsWith(distPrefix)) &&
      isFile(candidate)
    ) {
      return {
        path: candidate,
        body: await readFile(candidate),
      };
    }

    return {
      path: indexPath,
      body: await readFile(indexPath),
    };
  }

  app.get("/", async (_request, reply) => {
    const asset = await servePath("/");
    return reply.type(getMimeType(asset.path)).send(asset.body);
  });

  app.get("/*", async (request, reply) => {
    if (request.url === "/api" || request.url.startsWith("/api/")) {
      return reply.callNotFound();
    }

    const asset = await servePath(request.url);
    return reply.type(getMimeType(asset.path)).send(asset.body);
  });
}
