import type {
  PracticeSessionStatus,
  PracticeSessionSummary,
} from "@mypersonaltutor/shared";
import { ConflictError, NotFoundError } from "../../plugins/error-handler.js";
import type { SqliteDatabase } from "../connection.js";

interface PracticeSessionSummaryRow {
  session_id: string;
  summary: string;
  strengths: string;
  corrections: string;
  next_session_focus: string;
  created_at: string;
  updated_at: string;
}

export interface UpsertPracticeSessionSummaryInput {
  summary: string;
  strengths?: string | undefined;
  corrections?: string | undefined;
  nextSessionFocus?: string | undefined;
}

const SUMMARY_SELECT_COLUMNS = `session_id, summary, strengths, corrections,
  next_session_focus, created_at, updated_at`;

function mapRow(row: PracticeSessionSummaryRow): PracticeSessionSummary {
  return {
    sessionId: row.session_id,
    summary: row.summary,
    strengths: row.strengths,
    corrections: row.corrections,
    nextSessionFocus: row.next_session_focus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isTerminalStatus(status: PracticeSessionStatus): boolean {
  return status === "completed" || status === "cancelled";
}

/** SQLite persistence repository for structured, learner-confirmed practice session summaries. */
export class PracticeSessionSummaryRepository {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly nowProvider: () => Date = () => new Date(),
  ) {}

  findForSession(sessionId: string): PracticeSessionSummary | null {
    const session = this.db
      .prepare("SELECT id FROM practice_sessions WHERE id = ?")
      .get(sessionId) as { id: string } | undefined;

    if (!session) {
      throw new NotFoundError(`Practice session ${sessionId} was not found`);
    }

    const row = this.db
      .prepare(
        `SELECT ${SUMMARY_SELECT_COLUMNS}
         FROM practice_session_summaries
         WHERE session_id = ?`,
      )
      .get(sessionId) as PracticeSessionSummaryRow | undefined;

    return row ? mapRow(row) : null;
  }

  upsertForSession(
    sessionId: string,
    input: UpsertPracticeSessionSummaryInput,
  ): PracticeSessionSummary {
    return this.db.transaction((): PracticeSessionSummary => {
      const session = this.db
        .prepare("SELECT id, status FROM practice_sessions WHERE id = ?")
        .get(sessionId) as
        | { id: string; status: PracticeSessionStatus }
        | undefined;

      if (!session) {
        throw new NotFoundError(`Practice session ${sessionId} was not found`);
      }

      if (!isTerminalStatus(session.status)) {
        throw new ConflictError(
          `Practice session ${sessionId} must be completed or cancelled before saving a reflection (current status: ${session.status})`,
        );
      }

      const now = this.nowProvider().toISOString();
      const strengths = input.strengths ?? "";
      const corrections = input.corrections ?? "";
      const nextSessionFocus = input.nextSessionFocus ?? "";

      this.db
        .prepare(
          `INSERT INTO practice_session_summaries (
             session_id,
             summary,
             strengths,
             corrections,
             next_session_focus,
             created_at,
             updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(session_id) DO UPDATE SET
             summary = excluded.summary,
             strengths = excluded.strengths,
             corrections = excluded.corrections,
             next_session_focus = excluded.next_session_focus,
             updated_at = excluded.updated_at`,
        )
        .run(
          sessionId,
          input.summary,
          strengths,
          corrections,
          nextSessionFocus,
          now,
          now,
        );

      const persisted = this.db
        .prepare(
          `SELECT ${SUMMARY_SELECT_COLUMNS}
           FROM practice_session_summaries
           WHERE session_id = ?`,
        )
        .get(sessionId) as PracticeSessionSummaryRow;

      return mapRow(persisted);
    })();
  }
}
