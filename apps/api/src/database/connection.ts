import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { ensureManagedDataDirectory } from "../config/paths.js";

export interface SqliteRunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface SqliteStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): SqliteRunResult;
}

export interface SqliteDatabase {
  readonly open: boolean;
  pragma(sql: string): unknown;
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  transaction<T extends (...args: never[]) => unknown>(fn: T): T;
  close(): void;
}

export interface DatabaseHealth {
  ok: boolean;
  migrationsApplied: number;
}

function toPlainObject(
  row: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  return row ? { ...row } : undefined;
}

class NodeSqliteAdapter implements SqliteDatabase {
  private _open = true;
  private txDepth = 0;

  constructor(private readonly inner: DatabaseSync) {}

  get open(): boolean {
    return this._open;
  }

  pragma(sql: string): unknown {
    const trimmed = sql.trim();
    if (trimmed.includes("=")) {
      this.inner.exec(`PRAGMA ${trimmed}`);
      return undefined;
    }
    const rows = this.inner.prepare(`PRAGMA ${trimmed}`).all() as Array<
      Record<string, unknown>
    >;
    return rows.map((row) => ({ ...row }));
  }

  exec(sql: string): void {
    this.inner.exec(sql);
  }

  prepare(sql: string): SqliteStatement {
    const stmt = this.inner.prepare(sql);
    return {
      get: (...params: unknown[]): unknown =>
        toPlainObject(
          stmt.get(...(params as SQLInputValue[])) as
            | Record<string, unknown>
            | undefined,
        ),
      all: (...params: unknown[]): unknown[] =>
        (
          stmt.all(...(params as SQLInputValue[])) as Array<
            Record<string, unknown>
          >
        ).map((row) => ({ ...row })),
      run: (...params: unknown[]): SqliteRunResult => {
        const res = stmt.run(...(params as SQLInputValue[]));
        return {
          changes: Number(res.changes),
          lastInsertRowid: res.lastInsertRowid,
        };
      },
    };
  }

  transaction<T extends (...args: never[]) => unknown>(fn: T): T {
    const wrapped = (...args: Parameters<T>): ReturnType<T> => {
      const savepoint = `sp_${this.txDepth}`;
      if (this.txDepth === 0) {
        this.inner.exec("BEGIN");
      } else {
        this.inner.exec(`SAVEPOINT ${savepoint}`);
      }
      this.txDepth += 1;
      try {
        const result = fn(...args) as ReturnType<T>;
        this.txDepth -= 1;
        if (this.txDepth === 0) {
          this.inner.exec("COMMIT");
        } else {
          this.inner.exec(`RELEASE SAVEPOINT ${savepoint}`);
        }
        return result;
      } catch (error) {
        this.txDepth -= 1;
        try {
          if (this.txDepth === 0) {
            this.inner.exec("ROLLBACK");
          } else {
            this.inner.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          }
        } catch {
          // Ignore rollback failure when connection is already aborted.
        }
        throw error;
      }
    };
    return wrapped as T;
  }

  close(): void {
    if (this._open) {
      this.inner.close();
      this._open = false;
    }
  }
}

export interface OpenDatabaseOptions {
  managedDataDir?: string | null | undefined;
  platform?: NodeJS.Platform | undefined;
}

/**
 * Open a SQLite database connection using Node's built-in `node:sqlite`,
 * creating parent directories for file-backed databases and enabling foreign keys and WAL mode.
 */
export function openDatabase(
  databasePath: string,
  options: OpenDatabaseOptions = {},
): SqliteDatabase {
  if (databasePath !== ":memory:") {
    const parentDir = dirname(databasePath);
    const isManagedDir =
      typeof options.managedDataDir === "string" &&
      resolve(parentDir) === resolve(options.managedDataDir);

    if (isManagedDir) {
      ensureManagedDataDirectory(parentDir, { platform: options.platform });
    } else {
      mkdirSync(parentDir, { recursive: true });
    }
  }

  const db = new NodeSqliteAdapter(new DatabaseSync(databasePath));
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
