import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "../src/app.js";
import { closeDatabase, openDatabase } from "../src/database/connection.js";
import { runMigrations } from "../src/database/migrations/index.js";

test("GET /api/health returns a healthy service response", async () => {
  const app = buildApp({ databasePath: ":memory:", logger: false });

  try {
    const response = await app.inject({ method: "GET", url: "/api/health" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      status: "ok",
      service: "mypersonaltutor-api",
      version: "0.1.0",
    });
  } finally {
    await app.close();
  }
});

test("GET /api/ready returns 200 when database is open and migrated", async () => {
  const app = buildApp({ databasePath: ":memory:", logger: false });

  try {
    const response = await app.inject({ method: "GET", url: "/api/ready" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      status: "ready",
      service: "mypersonaltutor-api",
      version: "0.1.0",
      checks: {
        database: "ok",
        migrationsApplied: 1,
      },
    });
  } finally {
    await app.close();
  }
});

test("GET /api/ready returns 503 when database connection is unavailable", async () => {
  const db = openDatabase(":memory:");
  runMigrations(db);
  const app = buildApp({ database: db, databasePath: ":memory:", logger: false });

  try {
    closeDatabase(db);
    const response = await app.inject({ method: "GET", url: "/api/ready" });
    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.json(), {
      status: "not_ready",
      service: "mypersonaltutor-api",
      version: "0.1.0",
      checks: {
        database: "unavailable",
      },
    });
  } finally {
    await app.close();
  }
});
