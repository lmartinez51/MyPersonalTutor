import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database, { type Database as SqliteDatabase } from "better-sqlite3";

export type { SqliteDatabase };

export interface DatabaseHealth {
  ok: boolean;
  migrationsApplied: number;
}

/**
 * Open a SQLite database connection using `better-sqlite3`, creating parent
 * directories for file-backed databases and enabling foreign keys and WAL mode.
 */
export function openDatabase(databasePath: string): SqliteDatabase {
  if (databasePath !== ":memory:") {
    mkdirSync(dirname(databasePath), { recursive: true });
  }

  const db = new Database(databasePath);
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");

  if (databasePath !== ":memory:") {
    db.pragma("journal_mode = WAL");
  }

  return db;
}

/** Verify SQLite connectivity and report applied migration count. */
export function checkDatabaseHealth(db: SqliteDatabase): DatabaseHealth {
  if (!db.open) {
    return { ok: false, migrationsApplied: 0 };
  }

  try {
    const ping = db.prepare("SELECT 1 AS ok").get() as { ok: number } | undefined;
    if (!ping || ping.ok !== 1) {
      return { ok: false, migrationsApplied: 0 };
    }

    const migrationTable = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
      )
      .get() as { name: string } | undefined;

    if (!migrationTable) {
      return { ok: true, migrationsApplied: 0 };
    }

    const countRow = db
      .prepare("SELECT COUNT(*) AS count FROM schema_migrations")
      .get() as { count: number };

    return { ok: true, migrationsApplied: countRow.count };
  } catch {
    return { ok: false, migrationsApplied: 0 };
  }
}

/** Close an open SQLite database connection idempotently. */
export function closeDatabase(db: SqliteDatabase): void {
  if (db.open) {
    db.close();
  }
}
