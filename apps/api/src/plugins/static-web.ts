import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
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

const EXTERNAL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const HTML_COMMENT_PATTERN = /<!--[\s\S]*?-->/g;
const SCRIPT_TAG_PATTERN = /<script\b([^>]*)>/gi;
const LINK_TAG_PATTERN = /<link\b([^>]*)>/gi;
const ATTR_PATTERN =
  /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const REQUIRED_LINK_RELS = new Set(["stylesheet", "modulepreload"]);

export interface StaticWebOptions {
  distDir?: string | undefined;
  required?: boolean | undefined;
}

export interface VerifiedStaticWebAssets {
  distDir: string;
  indexPath: string;
  assets: string[];
}

export class StaticWebAssetsError extends Error {
  readonly distDir: string;
  readonly indexPath: string;
  readonly assetPath?: string | undefined;

  constructor(
    distDir: string,
    indexPath: string,
    reason: string,
    assetPath?: string,
  ) {
    const target = assetPath ?? indexPath;
    super(
      `Production web assets are not available at "${target}" (${reason}). Run "npm run build" before starting the production server.`,
    );
    this.name = "StaticWebAssetsError";
    this.distDir = distDir;
    this.indexPath = indexPath;
    this.assetPath = assetPath;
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

function isPathWithinDir(candidate: string, baseDir: string): boolean {
  const prefix = baseDir.endsWith(sep) ? baseDir : `${baseDir}${sep}`;
  return candidate.startsWith(prefix);
}

function parseTagAttributes(rawAttributes: string): Map<string, string> {
  const attrs = new Map<string, string>();
  ATTR_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTR_PATTERN.exec(rawAttributes)) !== null) {
    const name = match[1]?.toLowerCase();
    if (!name) {
      continue;
    }
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attrs.set(name, value);
  }
  return attrs;
}

function isExternalOrNonFileReference(rawRef: string): boolean {
  const trimmed = rawRef.trim();
  if (trimmed.length === 0) {
    return true;
  }
  if (trimmed.startsWith("#") || trimmed.startsWith("//")) {
    return true;
  }
  return EXTERNAL_SCHEME_PATTERN.test(trimmed);
}

/**
 * Extract local JavaScript entry scripts, stylesheet references, and
 * module-preload resources referenced by a built `index.html`.
 */
export function extractLocalHtmlAssetReferences(html: string): string[] {
  const strippedHtml = html.replace(HTML_COMMENT_PATTERN, "");
  const refs: string[] = [];
  const seen = new Set<string>();

  const pushRef = (rawRef: string | undefined) => {
    if (!rawRef) {
      return;
    }
    const trimmed = rawRef.trim();
    if (isExternalOrNonFileReference(trimmed) || seen.has(trimmed)) {
      return;
    }
    seen.add(trimmed);
    refs.push(trimmed);
  };

  SCRIPT_TAG_PATTERN.lastIndex = 0;
  let scriptMatch: RegExpExecArray | null;
  while ((scriptMatch = SCRIPT_TAG_PATTERN.exec(strippedHtml)) !== null) {
    const attrs = parseTagAttributes(scriptMatch[1] ?? "");
    pushRef(attrs.get("src"));
  }

  LINK_TAG_PATTERN.lastIndex = 0;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = LINK_TAG_PATTERN.exec(strippedHtml)) !== null) {
    const attrs = parseTagAttributes(linkMatch[1] ?? "");
    const relTokens = (attrs.get("rel") ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (relTokens.some((token) => REQUIRED_LINK_RELS.has(token))) {
      pushRef(attrs.get("href"));
    }
  }

  return refs;
}

function resolveContainedAssetPath(
  distDir: string,
  realDistDir: string,
  indexPath: string,
  rawRef: string,
): string {
  const withoutFragment = rawRef.split("#")[0] ?? "";
  const withoutQuery = withoutFragment.split("?")[0] ?? "";

  let decoded: string;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch {
    throw new StaticWebAssetsError(
      distDir,
      indexPath,
      `invalid URL encoding in asset reference "${rawRef}"`,
      rawRef,
    );
  }

  if (decoded.includes("\0") || decoded.includes("\\")) {
    throw new StaticWebAssetsError(
      distDir,
      indexPath,
      `invalid asset path "${rawRef}"`,
      rawRef,
    );
  }

  const relativeTarget = decoded.replace(/^\/+/, "");
  if (relativeTarget.length === 0) {
    throw new StaticWebAssetsError(
      distDir,
      indexPath,
      `empty local asset reference "${rawRef}"`,
      rawRef,
    );
  }

  const candidate = resolve(distDir, relativeTarget);
  if (!isPathWithinDir(candidate, distDir)) {
    throw new StaticWebAssetsError(
      distDir,
      indexPath,
      `referenced asset "${rawRef}" escapes the static web distribution directory`,
      candidate,
    );
  }

  if (!existsSync(candidate)) {
    throw new StaticWebAssetsError(
      distDir,
      indexPath,
      `referenced asset "${rawRef}" not found`,
      candidate,
    );
  }

  if (!isFile(candidate)) {
    throw new StaticWebAssetsError(
      distDir,
      indexPath,
      `referenced asset "${rawRef}" is not a regular file`,
      candidate,
    );
  }

  let realCandidate: string;
  try {
    realCandidate = realpathSync(candidate);
  } catch {
    throw new StaticWebAssetsError(
      distDir,
      indexPath,
      `referenced asset "${rawRef}" cannot be resolved`,
      candidate,
    );
  }

  if (!isPathWithinDir(realCandidate, realDistDir)) {
    throw new StaticWebAssetsError(
      distDir,
      indexPath,
      `referenced asset "${rawRef}" resolves outside the static web distribution directory`,
      candidate,
    );
  }

  try {
    accessSync(candidate, constants.R_OK);
  } catch {
    throw new StaticWebAssetsError(
      distDir,
      indexPath,
      `referenced asset "${rawRef}" is not readable`,
      candidate,
    );
  }

  return candidate;
}

/**
 * Verify that the built frontend entrypoint (`index.html`) and all local
 * JavaScript, stylesheet, and module-preload assets it references exist, stay
 * strictly confined within `distDir`, and are readable regular files.
 * Throws `StaticWebAssetsError` with actionable remediation if unavailable.
 */
export function verifyStaticWebAssets(
  distDir: string = DEFAULT_STATIC_WEB_DIST_DIR,
): VerifiedStaticWebAssets {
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

  let realDistDir: string;
  let realIndexPath: string;
  try {
    realDistDir = realpathSync(resolvedDistDir);
    realIndexPath = realpathSync(indexPath);
  } catch {
    throw new StaticWebAssetsError(
      resolvedDistDir,
      indexPath,
      "unable to resolve distribution path",
    );
  }

  if (!isPathWithinDir(realIndexPath, realDistDir)) {
    throw new StaticWebAssetsError(
      resolvedDistDir,
      indexPath,
      "index.html resolves outside the static web distribution directory",
    );
  }

  let indexHtml: string;
  try {
    indexHtml = readFileSync(indexPath, "utf8");
  } catch {
    throw new StaticWebAssetsError(
      resolvedDistDir,
      indexPath,
      "unable to read index.html",
    );
  }

  const localRefs = extractLocalHtmlAssetReferences(indexHtml);
  const assets = localRefs.map((ref) =>
    resolveContainedAssetPath(resolvedDistDir, realDistDir, indexPath, ref),
  );

  return { distDir: resolvedDistDir, indexPath, assets };
}

function isStaticAssetRequestPath(cleanPath: string): boolean {
  if (cleanPath.startsWith("/assets/")) {
    return true;
  }
  const extension = extname(cleanPath).toLowerCase();
  return extension.length > 0 && extension !== ".html";
}

/**
 * Serve the built Vite frontend (`apps/web/dist`) from Fastify on the single
 * local/container port while leaving `/api/*` untouched.
 * Missing static asset requests (e.g. `/assets/*`, `.js`, `.css`) return 404
 * rather than silently falling back to `index.html`.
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

  const realDistDir = realpathSync(distDir);

  async function resolveRequestAsset(
    requestPath: string,
  ): Promise<{ path: string; body: Buffer } | null> {
    let cleanPath: string;
    try {
      cleanPath = decodeURIComponent(requestPath.split("?")[0] ?? "/");
    } catch {
      return null;
    }

    if (cleanPath.includes("\0") || cleanPath.includes("\\")) {
      return null;
    }

    const relativePath = cleanPath.replace(/^\/+/, "");
    const candidate = resolve(distDir, relativePath || "index.html");

    if (candidate !== distDir && !isPathWithinDir(candidate, distDir)) {
      return null;
    }

    if (isPathWithinDir(candidate, distDir) && isFile(candidate)) {
      const realCandidate = realpathSync(candidate);
      if (isPathWithinDir(realCandidate, realDistDir)) {
        return {
          path: candidate,
          body: await readFile(candidate),
        };
      }
      return null;
    }

    if (isStaticAssetRequestPath(cleanPath)) {
      return null;
    }

    return {
      path: indexPath,
      body: await readFile(indexPath),
    };
  }

  app.get("/", async (_request, reply) => {
    const asset = await resolveRequestAsset("/");
    if (!asset) {
      return reply.callNotFound();
    }
    return reply.type(getMimeType(asset.path)).send(asset.body);
  });

  app.get("/*", async (request, reply) => {
    if (request.url === "/api" || request.url.startsWith("/api/")) {
      return reply.callNotFound();
    }

    const asset = await resolveRequestAsset(request.url);
    if (!asset) {
      return reply.callNotFound();
    }
    return reply.type(getMimeType(asset.path)).send(asset.body);
  });
}
