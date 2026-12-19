import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildApp } from "../src/app.js";
import {
  checkDatabaseHealth,
  closeDatabase,
  openDatabase,
} from "../src/database/connection.js";
import { runMigrations } from "../src/database/migrations/index.js";

test("openDatabase creates nested directories, runs idempotent migrations, and closes cleanly", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "mpt-db-test-"));
  const dbPath = join(tempRoot, "nested", "tutor.sqlite");

  try {
    const db = openDatabase(dbPath);
    assert.equal(db.open, true);
    assert.equal(existsSync(dbPath), true);

    const firstRun = runMigrations(db);
    assert.deepEqual(firstRun.applied, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.equal(firstRun.totalApplied, 9);

    const secondRun = runMigrations(db);
    assert.deepEqual(secondRun.applied, []);
    assert.equal(secondRun.totalApplied, 9);

    const health = checkDatabaseHealth(db);
    assert.deepEqual(health, { ok: true, migrationsApplied: 9 });

    closeDatabase(db);
    closeDatabase(db); // idempotent close
    assert.equal(db.open, false);
    assert.deepEqual(checkDatabaseHealth(db), {
      ok: false,
      migrationsApplied: 0,
    });
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("app.close() shuts down its owned SQLite database connection", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "mpt-app-close-"));
  const dbPath = join(tempRoot, "app.sqlite");

  try {
    const app = buildApp({ databasePath: dbPath, logger: false });
    const readyBeforeClose = await app.inject({
      method: "GET",
      url: "/api/ready",
    });
    assert.equal(readyBeforeClose.statusCode, 200);

    await app.close();

    // Verify file is unlocked and cleanly readable after Fastify shutdown.
    const reopened = openDatabase(dbPath);
    assert.equal(checkDatabaseHealth(reopened).ok, true);
    closeDatabase(reopened);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
