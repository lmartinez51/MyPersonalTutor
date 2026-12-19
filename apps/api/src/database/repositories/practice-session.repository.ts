import { randomUUID } from "node:crypto";
import type {
  LearnerLevel,
  PracticeSession,
  PracticeSessionEndReason,
  PracticeSessionHeartbeatResponse,
  PracticeSessionStatus,
  SupportedCorrectionMode,
} from "@mypersonaltutor/shared";
import { SESSION_STALE_TIMEOUT_MS } from "../../modules/sessions/lifecycle.js";
import { ConflictError, NotFoundError } from "../../plugins/error-handler.js";
import type { SqliteDatabase } from "../connection.js";

interface PracticeSessionRow {
  id: string;
  learner_id: string;
  learning_path_id: string;
  topic: string;
  status: PracticeSessionStatus;
  end_reason: PracticeSessionEndReason | null;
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

export interface StaleSessionRecoveryResult {
  recoveredCount: number;
  recoveredAt: string;
  staleCutoff: string;
}

const SESSION_SELECT_COLUMNS = `id, learner_id, learning_path_id, topic, status,
  end_reason, target_language, support_language, cefr_level, correction_mode,
  summary_notes, started_at, ended_at, created_at, updated_at`;

function mapRow(row: PracticeSessionRow): PracticeSession {
  return {
    id: row.id,
    learnerId: row.learner_id,
    learningPathId: row.learning_path_id,
    topic: row.topic,
    status: row.status,
    endReason: row.end_reason,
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

/** SQLite persistence repository for practice session metadata, heartbeats, and stale-session recovery. */
export class PracticeSessionRepository {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly nowProvider: () => Date = () => new Date(),
  ) {}

  create(input: CreatePracticeSessionInput): PracticeSession {
    const id = randomUUID();
    const now = this.nowProvider().toISOString();
    const status = input.status ?? "planned";
    const summaryNotes = input.summaryNotes ?? null;

    this.db
      .prepare(
        `INSERT INTO practice_sessions (
          id, learner_id, learning_path_id, topic, status,
          end_reason, target_language, support_language, cefr_level, correction_mode,
          summary_notes, started_at, ended_at, last_activity_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.learnerId,
        input.learningPathId,
        input.topic,
        status,
        null,
        input.targetLanguage,
        input.supportLanguage,
        input.cefrLevel,
        input.correctionMode,
        summaryNotes,
        now,
        null,
        now,
        now,
        now,
      );

    return {
      id,
      learnerId: input.learnerId,
      learningPathId: input.learningPathId,
      topic: input.topic,
      status,
      endReason: null,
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
    return this.db.transaction(() => {
      const existing = this.findById(id);
      if (!existing) {
        return null;
      }

      const isTerminal =
        existing.status === "completed" || existing.status === "cancelled";
      if (
        isTerminal &&
        patch.status !== undefined &&
        patch.status !== existing.status
      ) {
        throw new ConflictError(
          `Practice session ${id} is already ${existing.status} and cannot transition to ${patch.status}`,
        );
      }

      const now = this.nowProvider().toISOString();
      const updatedStatus = patch.status ?? existing.status;
      const isActivatingFromPlanned =
        existing.status === "planned" && updatedStatus === "active";

      let updatedEndedAt =
        patch.endedAt !== undefined ? patch.endedAt : existing.endedAt;
      if (
        patch.endedAt === undefined &&
        existing.endedAt === null &&
        (updatedStatus === "completed" || updatedStatus === "cancelled")
      ) {
        updatedEndedAt = now;
      }

      let updatedEndReason: PracticeSessionEndReason | null =
        existing.endReason;
      if (patch.status !== undefined && patch.status !== existing.status) {
        if (patch.status === "completed") {
          updatedEndReason = "normal_completion";
        } else if (patch.status === "cancelled") {
          updatedEndReason = "unexpected_disconnect";
        } else {
          updatedEndReason = null;
        }
      }

      const updated: PracticeSession = {
        ...existing,
        topic: patch.topic ?? existing.topic,
        status: updatedStatus,
        endReason: updatedEndReason,
        summaryNotes:
          patch.summaryNotes !== undefined
            ? patch.summaryNotes
            : existing.summaryNotes,
        endedAt: updatedEndedAt,
        updatedAt: now,
      };

      if (isActivatingFromPlanned) {
        this.db
          .prepare(
            `UPDATE practice_sessions
             SET topic = ?,
                 status = ?,
                 end_reason = ?,
                 summary_notes = ?,
                 ended_at = ?,
                 last_activity_at = ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(
            updated.topic,
            updated.status,
            updated.endReason,
            updated.summaryNotes,
            updated.endedAt,
            now,
            updated.updatedAt,
            id,
          );
      } else {
        this.db
          .prepare(
            `UPDATE practice_sessions
             SET topic = ?,
                 status = ?,
                 end_reason = ?,
                 summary_notes = ?,
                 ended_at = ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(
            updated.topic,
            updated.status,
            updated.endReason,
            updated.summaryNotes,
            updated.endedAt,
            updated.updatedAt,
            id,
          );
      }

      return updated;
    })();
  }

  /**
   * Record server-authoritative liveness activity for an active practice session.
   * Rejects missing sessions with NotFoundError (404) and non-active sessions with ConflictError (409).
   */
  recordHeartbeat(id: string): PracticeSessionHeartbeatResponse {
    return this.db.transaction((): PracticeSessionHeartbeatResponse => {
      const row = this.db
        .prepare(
          `SELECT id, status
           FROM practice_sessions
           WHERE id = ?`,
        )
        .get(id) as
        | { id: string; status: PracticeSessionStatus }
        | undefined;

      if (!row) {
        throw new NotFoundError(`Practice session ${id} was not found`);
      }

      if (row.status !== "active") {
        throw new ConflictError(
          `Practice session ${id} is not active (current status: ${row.status})`,
        );
      }

      const lastActivityAt = this.nowProvider().toISOString();
      this.db
        .prepare(
          `UPDATE practice_sessions
           SET last_activity_at = ?
           WHERE id = ? AND status = 'active'`,
        )
        .run(lastActivityAt, id);

      return {
        id: row.id,
        status: "active",
        lastActivityAt,
      };
    })();
  }

  /**
   * Atomically recover active sessions whose last recorded activity is at or
   * before the stale cutoff (`now - staleTimeoutMs`).
   */
  recoverStaleActiveSessions(
    staleTimeoutMs: number = SESSION_STALE_TIMEOUT_MS,
  ): StaleSessionRecoveryResult {
    return this.db.transaction(() => {
      const nowDate = this.nowProvider();
      const recoveredAt = nowDate.toISOString();
      const staleCutoff = new Date(
        nowDate.getTime() - staleTimeoutMs,
      ).toISOString();

      const result = this.db
        .prepare(
          `UPDATE practice_sessions
           SET status = 'cancelled',
               end_reason = 'stale_recovery',
               ended_at = ?,
               updated_at = ?
           WHERE status = 'active'
             AND last_activity_at <= ?`,
        )
        .run(recoveredAt, recoveredAt, staleCutoff);

      return {
        recoveredCount: Number(result.changes),
        recoveredAt,
        staleCutoff,
      };
    })();
  }

  delete(id: string): boolean {
    return this.db.transaction(() => {
      const existing = this.db
        .prepare("SELECT 1 AS found FROM practice_sessions WHERE id = ?")
        .get(id) as { found: number } | undefined;

      if (!existing) {
        return false;
      }

      const now = this.nowProvider().toISOString();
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
