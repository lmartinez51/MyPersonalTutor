import { randomUUID } from "node:crypto";
import type {
  LearnerLevel,
  PracticeSession,
  PracticeSessionStatus,
  SupportedCorrectionMode,
} from "@mypersonaltutor/shared";
import type { SqliteDatabase } from "../connection.js";

interface PracticeSessionRow {
  id: string;
  learner_id: string;
  learning_path_id: string;
  topic: string;
  status: PracticeSessionStatus;
  target_language: string;
  support_language: string;
  cefr_level: LearnerLevel;
  correction_mode: SupportedCorrectionMode;
  summary_notes: string | null;
  started_at: string;
  ended_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreatePracticeSessionInput {
  learnerId: string;
  learningPathId: string;
  topic: string;
  status?: PracticeSessionStatus | undefined;
  targetLanguage: string;
  supportLanguage: string;
  cefrLevel: LearnerLevel;
  correctionMode: SupportedCorrectionMode;
  summaryNotes?: string | null | undefined;
}

export interface UpdatePracticeSessionInput {
  topic?: string | undefined;
  status?: PracticeSessionStatus | undefined;
  summaryNotes?: string | null | undefined;
  endedAt?: string | null | undefined;
}

export interface ListPracticeSessionsFilter {
  learnerId?: string | undefined;
  learningPathId?: string | undefined;
}

const SESSION_SELECT_COLUMNS = `id, learner_id, learning_path_id, topic, status,
  target_language, support_language, cefr_level, correction_mode,
  summary_notes, started_at, ended_at, created_at, updated_at`;

function mapRow(row: PracticeSessionRow): PracticeSession {
  return {
    id: row.id,
    learnerId: row.learner_id,
    learningPathId: row.learning_path_id,
    topic: row.topic,
    status: row.status,
    targetLanguage: row.target_language,
    supportLanguage: row.support_language,
    cefrLevel: row.cefr_level,
    correctionMode: row.correction_mode,
    summaryNotes: row.summary_notes,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** SQLite persistence repository for practice session metadata and snapshots. */
export class PracticeSessionRepository {
  constructor(private readonly db: SqliteDatabase) {}

  create(input: CreatePracticeSessionInput): PracticeSession {
    const id = randomUUID();
    const now = new Date().toISOString();
    const status = input.status ?? "planned";
    const summaryNotes = input.summaryNotes ?? null;

    this.db
      .prepare(
        `INSERT INTO practice_sessions (
          id, learner_id, learning_path_id, topic, status,
          target_language, support_language, cefr_level, correction_mode,
          summary_notes, started_at, ended_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.learnerId,
        input.learningPathId,
        input.topic,
        status,
        input.targetLanguage,
        input.supportLanguage,
        input.cefrLevel,
        input.correctionMode,
        summaryNotes,
        now,
        null,
        now,
        now,
      );

    return {
      id,
      learnerId: input.learnerId,
      learningPathId: input.learningPathId,
      topic: input.topic,
      status,
      targetLanguage: input.targetLanguage,
      supportLanguage: input.supportLanguage,
      cefrLevel: input.cefrLevel,
      correctionMode: input.correctionMode,
      summaryNotes,
      startedAt: now,
      endedAt: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  findById(id: string): PracticeSession | null {
    const row = this.db
      .prepare(
        `SELECT ${SESSION_SELECT_COLUMNS}
         FROM practice_sessions
         WHERE id = ?`,
      )
      .get(id) as PracticeSessionRow | undefined;

    return row ? mapRow(row) : null;
  }

  list(filter?: ListPracticeSessionsFilter): PracticeSession[] {
    const conditions: string[] = [];
    const params: string[] = [];

    if (filter?.learnerId) {
      conditions.push("learner_id = ?");
      params.push(filter.learnerId);
    }

    if (filter?.learningPathId) {
      conditions.push("learning_path_id = ?");
      params.push(filter.learningPathId);
    }

    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    const rows = this.db
      .prepare(
        `SELECT ${SESSION_SELECT_COLUMNS}
         FROM practice_sessions
         ${whereClause}
         ORDER BY created_at DESC, id ASC`,
      )
      .all(...params) as PracticeSessionRow[];

    return rows.map(mapRow);
  }

  update(id: string, patch: UpdatePracticeSessionInput): PracticeSession | null {
    const existing = this.findById(id);
    if (!existing) {
      return null;
    }

    const updatedStatus = patch.status ?? existing.status;
    let updatedEndedAt =
      patch.endedAt !== undefined ? patch.endedAt : existing.endedAt;
    if (
      patch.endedAt === undefined &&
      existing.endedAt === null &&
      (updatedStatus === "completed" || updatedStatus === "cancelled")
    ) {
      updatedEndedAt = new Date().toISOString();
    }

    const updated: PracticeSession = {
      ...existing,
      topic: patch.topic ?? existing.topic,
      status: updatedStatus,
      summaryNotes:
        patch.summaryNotes !== undefined
          ? patch.summaryNotes
          : existing.summaryNotes,
      endedAt: updatedEndedAt,
      updatedAt: new Date().toISOString(),
    };

    this.db
      .prepare(
        `UPDATE practice_sessions
         SET topic = ?,
             status = ?,
             summary_notes = ?,
             ended_at = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        updated.topic,
        updated.status,
        updated.summaryNotes,
        updated.endedAt,
        updated.updatedAt,
        id,
      );

    return updated;
  }

  delete(id: string): boolean {
    return this.db.transaction(() => {
      const existing = this.db
        .prepare("SELECT 1 AS found FROM practice_sessions WHERE id = ?")
        .get(id) as { found: number } | undefined;

      if (!existing) {
        return false;
      }

      const now = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE vocabulary_items
           SET source_session_id = NULL,
               updated_at = ?
           WHERE source_session_id = ?`,
        )
        .run(now, id);

      const result = this.db
        .prepare("DELETE FROM practice_sessions WHERE id = ?")
        .run(id);

      return result.changes > 0;
    })();
  }
}
