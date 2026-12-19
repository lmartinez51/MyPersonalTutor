import { randomUUID } from "node:crypto";
import type {
  LearningObservation,
  LearningObservationEvidence,
  LearningObservationKind,
  LearningObservationKindFilter,
  LearningObservationStatus,
  LearningObservationStatusFilter,
  PracticeSessionEndReason,
  PracticeSessionStatus,
} from "@mypersonaltutor/shared";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../../plugins/error-handler.js";
import type { SqliteDatabase } from "../connection.js";
import { escapeLikePattern } from "../vocabulary-utils.js";

interface LearningObservationRow {
  id: string;
  learning_path_id: string;
  kind: LearningObservationKind;
  title: string;
  description: string;
  status: LearningObservationStatus;
  evidence_count: number;
  created_at: string;
  updated_at: string;
}

interface LearningObservationEvidenceRow {
  observation_id: string;
  session_id: string;
  learning_path_id: string;
  note: string;
  observed_at: string;
  session_topic: string;
  session_status: PracticeSessionStatus;
  session_end_reason: PracticeSessionEndReason | null;
  session_started_at: string;
}

interface SessionLookupRow {
  id: string;
  learning_path_id: string;
  topic: string;
  status: PracticeSessionStatus;
  end_reason: PracticeSessionEndReason | null;
  started_at: string;
}

export interface CreateLearningObservationInput {
  learningPathId: string;
  kind: LearningObservationKind;
  title: string;
  description: string;
}

export interface UpdateLearningObservationInput {
  kind?: LearningObservationKind | undefined;
  title?: string | undefined;
  description?: string | undefined;
  status?: LearningObservationStatus | undefined;
}

export interface ListLearningObservationsFilter {
  status?: LearningObservationStatusFilter | undefined;
  kind?: LearningObservationKindFilter | undefined;
  q?: string | undefined;
}

export interface AddLearningObservationEvidenceInput {
  sessionId: string;
  note?: string | undefined;
}

const OBSERVATION_SELECT_COLUMNS = `
  o.id,
  o.learning_path_id,
  o.kind,
  o.title,
  o.description,
  o.status,
  (
    SELECT COUNT(*)
    FROM learning_observation_evidence e
    WHERE e.observation_id = o.id
  ) AS evidence_count,
  o.created_at,
  o.updated_at
`;

function mapObservationRow(row: LearningObservationRow): LearningObservation {
  return {
    id: row.id,
    learningPathId: row.learning_path_id,
    kind: row.kind,
    title: row.title,
    description: row.description,
    status: row.status,
    evidenceCount: Number(row.evidence_count),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapEvidenceRow(
  row: LearningObservationEvidenceRow,
): LearningObservationEvidence {
  return {
    observationId: row.observation_id,
    sessionId: row.session_id,
    learningPathId: row.learning_path_id,
    note: row.note,
    observedAt: row.observed_at,
    session: {
      id: row.session_id,
      topic: row.session_topic,
      status: row.session_status,
      endReason: row.session_end_reason,
      startedAt: row.session_started_at,
    },
  };
}

function isUniqueOrPrimaryKeyConstraintError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const message = error.message.toLowerCase();
  return (
    message.includes("unique constraint failed") ||
    message.includes("primary key constraint failed") ||
    message.includes("constraint_unique") ||
    message.includes("constraint_primarykey")
  );
}

function isTerminalSessionStatus(status: PracticeSessionStatus): boolean {
  return status === "completed" || status === "cancelled";
}

/** SQLite persistence repository for learning-path-scoped observations and session evidence. */
export class LearningObservationRepository {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly nowProvider: () => Date = () => new Date(),
  ) {}

  create(input: CreateLearningObservationInput): LearningObservation {
    const id = randomUUID();
    const now = this.nowProvider().toISOString();
    const title = input.title.normalize("NFC").trim();
    const description = input.description.normalize("NFC").trim();

    this.db
      .prepare(
        `INSERT INTO learning_observations (
          id, learning_path_id, kind, title, description,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
      )
      .run(id, input.learningPathId, input.kind, title, description, now, now);

    return {
      id,
      learningPathId: input.learningPathId,
      kind: input.kind,
      title,
      description,
      status: "active",
      evidenceCount: 0,
      createdAt: now,
      updatedAt: now,
    };
  }

  findByIdForPath(
    learningPathId: string,
    observationId: string,
  ): LearningObservation | null {
    const row = this.db
      .prepare(
        `SELECT ${OBSERVATION_SELECT_COLUMNS}
         FROM learning_observations o
         WHERE o.id = ? AND o.learning_path_id = ?`,
      )
      .get(observationId, learningPathId) as LearningObservationRow | undefined;

    return row ? mapObservationRow(row) : null;
  }

  listByPath(
    learningPathId: string,
    filter?: ListLearningObservationsFilter,
  ): LearningObservation[] {
    const status = filter?.status ?? "active";
    const kind = filter?.kind ?? "all";
    const conditions: string[] = ["o.learning_path_id = ?"];
    const params: string[] = [learningPathId];

    if (status !== "all") {
      conditions.push("o.status = ?");
      params.push(status);
    }

    if (kind !== "all") {
      conditions.push("o.kind = ?");
      params.push(kind);
    }

    const rawQuery = filter?.q?.normalize("NFC").trim();
    if (rawQuery) {
      const pattern = `%${escapeLikePattern(rawQuery.toLowerCase())}%`;
      conditions.push(
        "(lower(o.title) LIKE ? ESCAPE '\\' OR lower(o.description) LIKE ? ESCAPE '\\')",
      );
      params.push(pattern, pattern);
    }

    const rows = this.db
      .prepare(
        `SELECT ${OBSERVATION_SELECT_COLUMNS}
         FROM learning_observations o
         WHERE ${conditions.join(" AND ")}
         ORDER BY o.updated_at DESC, o.id ASC`,
      )
      .all(...params) as LearningObservationRow[];

    return rows.map(mapObservationRow);
  }

  updateForPath(
    learningPathId: string,
    observationId: string,
    patch: UpdateLearningObservationInput,
  ): LearningObservation | null {
    return this.db.transaction((): LearningObservation | null => {
      const existing = this.findByIdForPath(learningPathId, observationId);
      if (!existing) {
        return null;
      }

      const nextKind = patch.kind ?? existing.kind;
      const nextStatus = patch.status ?? existing.status;

      if (nextStatus === "resolved" && nextKind !== "recurring_error") {
        throw new ValidationError(
          "Only recurring error observations can be marked as resolved",
          [
            {
              field: patch.status === "resolved" ? "status" : "kind",
              message:
                "Resolved status is only valid for recurring_error observations",
            },
          ],
        );
      }

      const nextTitle =
        patch.title !== undefined
          ? patch.title.normalize("NFC").trim()
          : existing.title;
      const nextDescription =
        patch.description !== undefined
          ? patch.description.normalize("NFC").trim()
          : existing.description;
      const updatedAt = this.nowProvider().toISOString();

      this.db
        .prepare(
          `UPDATE learning_observations
           SET kind = ?,
               title = ?,
               description = ?,
               status = ?,
               updated_at = ?
           WHERE id = ? AND learning_path_id = ?`,
        )
        .run(
          nextKind,
          nextTitle,
          nextDescription,
          nextStatus,
          updatedAt,
          observationId,
          learningPathId,
        );

      return {
        ...existing,
        kind: nextKind,
        title: nextTitle,
        description: nextDescription,
        status: nextStatus,
        updatedAt,
      };
    })();
  }

  deleteForPath(learningPathId: string, observationId: string): boolean {
    const result = this.db
      .prepare(
        "DELETE FROM learning_observations WHERE id = ? AND learning_path_id = ?",
      )
      .run(observationId, learningPathId);
    return result.changes > 0;
  }

  listEvidenceForObservation(
    learningPathId: string,
    observationId: string,
  ): LearningObservationEvidence[] | null {
    const existing = this.db
      .prepare(
        `SELECT 1 AS found
         FROM learning_observations
         WHERE id = ? AND learning_path_id = ?`,
      )
      .get(observationId, learningPathId) as { found: number } | undefined;

    if (!existing) {
      return null;
    }

    const rows = this.db
      .prepare(
        `SELECT
           e.observation_id,
           e.session_id,
           e.learning_path_id,
           e.note,
           e.observed_at,
           s.topic AS session_topic,
           s.status AS session_status,
           s.end_reason AS session_end_reason,
           s.started_at AS session_started_at
         FROM learning_observation_evidence e
         INNER JOIN practice_sessions s
           ON s.id = e.session_id
          AND s.learning_path_id = e.learning_path_id
         WHERE e.observation_id = ? AND e.learning_path_id = ?
         ORDER BY e.observed_at DESC, e.session_id ASC`,
      )
      .all(observationId, learningPathId) as LearningObservationEvidenceRow[];

    return rows.map(mapEvidenceRow);
  }

  addEvidenceForObservation(
    learningPathId: string,
    observationId: string,
    input: AddLearningObservationEvidenceInput,
  ): LearningObservationEvidence {
    return this.db.transaction((): LearningObservationEvidence => {
      const observation = this.db
        .prepare(
          `SELECT id
           FROM learning_observations
           WHERE id = ? AND learning_path_id = ?`,
        )
        .get(observationId, learningPathId) as { id: string } | undefined;

      if (!observation) {
        throw new NotFoundError(
          `Learning observation ${observationId} was not found in learning path ${learningPathId}`,
        );
      }

      const session = this.db
        .prepare(
          `SELECT id, learning_path_id, topic, status, end_reason, started_at
           FROM practice_sessions
           WHERE id = ?`,
        )
        .get(input.sessionId) as SessionLookupRow | undefined;

      if (!session) {
        throw new ValidationError(
          "The specified practice session does not exist",
          [
            {
              field: "sessionId",
              message: "Practice session was not found",
            },
          ],
        );
      }

      if (session.learning_path_id !== learningPathId) {
        throw new ValidationError(
          "The specified practice session belongs to a different learning path",
          [
            {
              field: "sessionId",
              message:
                "Practice session must belong to the same learning path",
            },
          ],
        );
      }

      if (!isTerminalSessionStatus(session.status)) {
        throw new ConflictError(
          `Practice session ${session.id} must be completed or cancelled before linking as evidence (current status: ${session.status})`,
        );
      }

      const observedAt = this.nowProvider().toISOString();
      const note =
        input.note !== undefined ? input.note.normalize("NFC").trim() : "";

      try {
        this.db
          .prepare(
            `INSERT INTO learning_observation_evidence (
               observation_id,
               session_id,
               learning_path_id,
               note,
               observed_at
             ) VALUES (?, ?, ?, ?, ?)`,
          )
          .run(observationId, session.id, learningPathId, note, observedAt);
      } catch (error) {
        if (isUniqueOrPrimaryKeyConstraintError(error)) {
          throw new ConflictError(
            "This practice session is already linked as evidence for this observation.",
          );
        }
        throw error;
      }

      return {
        observationId,
        sessionId: session.id,
        learningPathId,
        note,
        observedAt,
        session: {
          id: session.id,
          topic: session.topic,
          status: session.status,
          endReason: session.end_reason,
          startedAt: session.started_at,
        },
      };
    })();
  }

  removeEvidenceForObservation(
    learningPathId: string,
    observationId: string,
    sessionId: string,
  ): boolean {
    return this.db.transaction((): boolean => {
      const observation = this.db
        .prepare(
          `SELECT id
           FROM learning_observations
           WHERE id = ? AND learning_path_id = ?`,
        )
        .get(observationId, learningPathId) as { id: string } | undefined;

      if (!observation) {
        throw new NotFoundError(
          `Learning observation ${observationId} was not found in learning path ${learningPathId}`,
        );
      }

      const result = this.db
        .prepare(
          `DELETE FROM learning_observation_evidence
           WHERE observation_id = ?
             AND session_id = ?
             AND learning_path_id = ?`,
        )
        .run(observationId, sessionId, learningPathId);

      return result.changes > 0;
    })();
  }
}
