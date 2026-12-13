import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import type { FastifyInstance } from "fastify";
import { REPO_ROOT } from "../config/env.js";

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
 * Serve the built Vite frontend (`apps/web/dist`) from Fastify on the single
 * container port while leaving `/api/*` untouched.
 */
export function registerStaticWeb(
  app: FastifyInstance,
  distDir: string = resolve(REPO_ROOT, "apps/web/dist"),
): void {
  const indexPath = resolve(distDir, "index.html");
  if (!existsSync(indexPath)) {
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
