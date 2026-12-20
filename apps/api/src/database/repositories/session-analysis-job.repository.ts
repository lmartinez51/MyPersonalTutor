import { randomUUID } from "node:crypto";
import type {
  FinalizePracticeSessionResponse,
  LearnerLevel,
  LearningObservationStatus,
  PracticeSession,
  PracticeSessionEndReason,
  PracticeSessionStatus,
  SessionLearningAnalysisJob,
  SessionLearningAnalysisStatus,
  SessionTranscriptMessage,
  SupportedCorrectionMode,
} from "@mypersonaltutor/shared";
import { learningAnalysisProposalSchema } from "../../modules/analysis/prompts.js";
import {
  LearningAnalysisProviderError,
  type LearningAnalysisProposal,
} from "../../modules/analysis/types.js";
import { ConflictError, NotFoundError } from "../../plugins/error-handler.js";
import type { SqliteDatabase } from "../connection.js";

export const ANALYSIS_MAX_TRANSCRIPT_MESSAGES = 400;
export const ANALYSIS_MAX_TRANSCRIPT_CHARS = 100_000;
export const ANALYSIS_MAX_MESSAGE_CHARS = 4_000;
export const ANALYSIS_PAYLOAD_TTL_MS = 24 * 60 * 60 * 1000;
export const ANALYSIS_MAX_ATTEMPTS = 4;
export const ANALYSIS_LEASE_MS = 90_000;

interface AnalysisJobRow {
  session_id: string;
  learning_path_id: string;
  status: SessionLearningAnalysisStatus;
  transcript_payload: string | null;
  attempt_count: number;
  next_retry_at: string | null;
  lease_expires_at: string | null;
  expires_at: string;
  completed_at: string | null;
  error_code: string | null;
  created_at: string;
  updated_at: string;
}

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

interface ClaimedJobJoinRow {
  session_id: string;
  learning_path_id: string;
  transcript_payload: string | null;
  attempt_count: number;
  expires_at: string;
  session_topic: string;
  target_language: string;
  support_language: string;
  cefr_level: LearnerLevel;
  correction_mode: SupportedCorrectionMode;
}

export interface ClaimedSessionAnalysisJob {
  sessionId: string;
  learningPathId: string;
  attemptCount: number;
  expiresAt: string;
  sessionTopic: string;
  targetLanguage: string;
  supportLanguage: string;
  cefrLevel: LearnerLevel;
  correctionMode: SupportedCorrectionMode;
  transcript: SessionTranscriptMessage[];
}

export interface FinalizeSessionInput {
  status: "completed" | "cancelled";
  transcript?: readonly SessionTranscriptMessage[] | undefined;
}

const SESSION_SELECT_COLUMNS = `id, learner_id, learning_path_id, topic, status,
  end_reason, target_language, support_language, cefr_level, correction_mode,
  summary_notes, started_at, ended_at, created_at, updated_at`;

const JOB_PUBLIC_COLUMNS = `session_id, learning_path_id, status, attempt_count,
  error_code, created_at, updated_at, completed_at, expires_at`;

function mapSessionRow(row: PracticeSessionRow): PracticeSession {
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

function mapJobRow(
  row: Omit<
    AnalysisJobRow,
    "transcript_payload" | "next_retry_at" | "lease_expires_at"
  >,
): SessionLearningAnalysisJob {
  return {
    sessionId: row.session_id,
    learningPathId: row.learning_path_id,
    status: row.status,
    attemptCount: Number(row.attempt_count),
    errorCode: row.error_code,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
    expiresAt: row.expires_at,
  };
}

function classifyTranscriptForEnqueue(
  transcript: readonly SessionTranscriptMessage[] | undefined,
):
  | { kind: "ok"; messages: SessionTranscriptMessage[] }
  | { kind: "skipped"; reason: "empty_transcript" | "transcript_too_large" } {
  if (!transcript || transcript.length === 0) {
    return { kind: "skipped", reason: "empty_transcript" };
  }

  // Check raw message count before any filtering so oversized payloads are never silently dropped.
  if (transcript.length > ANALYSIS_MAX_TRANSCRIPT_MESSAGES) {
    return { kind: "skipped", reason: "transcript_too_large" };
  }

  const normalized: SessionTranscriptMessage[] = [];
  let totalChars = 0;

  for (const message of transcript) {
    const text = message.text.normalize("NFC").trim();
    if (text.length === 0) {
      continue;
    }
    if (text.length > ANALYSIS_MAX_MESSAGE_CHARS) {
      return { kind: "skipped", reason: "transcript_too_large" };
    }
    totalChars += text.length;
    if (totalChars > ANALYSIS_MAX_TRANSCRIPT_CHARS) {
      return { kind: "skipped", reason: "transcript_too_large" };
    }
    normalized.push({ role: message.role, text });
  }

  if (normalized.length === 0) {
    return { kind: "skipped", reason: "empty_transcript" };
  }

  return { kind: "ok", messages: normalized };
}

function parseStoredTranscript(raw: string | null): SessionTranscriptMessage[] | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return null;
    }
    const messages: SessionTranscriptMessage[] = [];
    for (const item of parsed) {
      if (
        typeof item !== "object" ||
        item === null ||
        (item.role !== "user" && item.role !== "assistant") ||
        typeof item.text !== "string"
      ) {
        return null;
      }
      const trimmed = item.text.trim();
      if (trimmed.length > 0) {
        messages.push({ role: item.role, text: trimmed });
      }
    }
    return messages.length > 0 ? messages : null;
  } catch {
    return null;
  }
}

/**
 * Durable SQLite repository for post-session AI learning analysis jobs,
 * atomic session finalization, bounded temporary transcript storage, and
 * atomic observation/evidence persistence.
 */
export class SessionAnalysisJobRepository {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly nowProvider: () => Date = () => new Date(),
  ) {}

  /** Return sanitized job metadata for a session (never returns transcript payload). */
  findBySessionId(sessionId: string): SessionLearningAnalysisJob | null {
    const row = this.db
      .prepare(
        `SELECT ${JOB_PUBLIC_COLUMNS}
         FROM session_learning_analysis_jobs
         WHERE session_id = ?`,
      )
      .get(sessionId) as
      | Omit<
          AnalysisJobRow,
          "transcript_payload" | "next_retry_at" | "lease_expires_at"
        >
      | undefined;

    return row ? mapJobRow(row) : null;
  }

  /**
   * Atomically finalize a practice session and enqueue (or skip) its single
   * post-session learning analysis job.
   */
  finalizeSessionAndEnqueue(
    sessionId: string,
    input: FinalizeSessionInput,
  ): FinalizePracticeSessionResponse {
    return this.db.transaction((): FinalizePracticeSessionResponse => {
      const existingRow = this.db
        .prepare(
          `SELECT ${SESSION_SELECT_COLUMNS}
           FROM practice_sessions
           WHERE id = ?`,
        )
        .get(sessionId) as PracticeSessionRow | undefined;

      if (!existingRow) {
        throw new NotFoundError(`Practice session ${sessionId} was not found`);
      }

      const existing = mapSessionRow(existingRow);
      const isTerminal =
        existing.status === "completed" || existing.status === "cancelled";

      if (isTerminal && input.status !== existing.status) {
        throw new ConflictError(
          `Practice session ${sessionId} is already ${existing.status} and cannot transition to ${input.status}`,
        );
      }

      const existingJob = this.findBySessionId(sessionId);
      if (isTerminal) {
        if (existingJob) {
          return { session: existing, analysis: existingJob };
        }

        const nowDate = this.nowProvider();
        const nowIso = nowDate.toISOString();
        const skipReason =
          existing.endReason === "stale_recovery"
            ? "stale_recovery"
            : "already_finalized";

        this.db
          .prepare(
            `INSERT INTO session_learning_analysis_jobs (
              session_id, learning_path_id, status, transcript_payload,
              attempt_count, next_retry_at, lease_expires_at, expires_at,
              completed_at, error_code, created_at, updated_at
            ) VALUES (?, ?, 'skipped', NULL, 0, NULL, NULL, ?, ?, ?, ?, ?)`,
          )
          .run(
            existing.id,
            existing.learningPathId,
            nowIso,
            nowIso,
            skipReason,
            nowIso,
            nowIso,
          );

        return {
          session: existing,
          analysis: {
            sessionId: existing.id,
            learningPathId: existing.learningPathId,
            status: "skipped",
            attemptCount: 0,
            errorCode: skipReason,
            createdAt: nowIso,
            updatedAt: nowIso,
            completedAt: nowIso,
            expiresAt: nowIso,
          },
        };
      }

      if (existing.status !== "active") {
        throw new ConflictError(
          `Practice session ${sessionId} has status ${existing.status} and must be active before it can be finalized`,
        );
      }

      const nowDate = this.nowProvider();
      const nowIso = nowDate.toISOString();
      const endReason: PracticeSessionEndReason =
        input.status === "completed"
          ? "normal_completion"
          : "unexpected_disconnect";
      const endedAt = existing.endedAt ?? nowIso;

      this.db
        .prepare(
          `UPDATE practice_sessions
           SET status = ?,
               end_reason = ?,
               ended_at = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(input.status, endReason, endedAt, nowIso, sessionId);

      const finalizedSession: PracticeSession = {
        ...existing,
        status: input.status,
        endReason,
        endedAt,
        updatedAt: nowIso,
      };

      if (existingJob) {
        return { session: finalizedSession, analysis: existingJob };
      }

      const classification = classifyTranscriptForEnqueue(input.transcript);
      if (classification.kind === "skipped") {
        this.db
          .prepare(
            `INSERT INTO session_learning_analysis_jobs (
              session_id, learning_path_id, status, transcript_payload,
              attempt_count, next_retry_at, lease_expires_at, expires_at,
              completed_at, error_code, created_at, updated_at
            ) VALUES (?, ?, 'skipped', NULL, 0, NULL, NULL, ?, ?, ?, ?, ?)`,
          )
          .run(
            finalizedSession.id,
            finalizedSession.learningPathId,
            nowIso,
            nowIso,
            classification.reason,
            nowIso,
            nowIso,
          );

        return {
          session: finalizedSession,
          analysis: {
            sessionId: finalizedSession.id,
            learningPathId: finalizedSession.learningPathId,
            status: "skipped",
            attemptCount: 0,
            errorCode: classification.reason,
            createdAt: nowIso,
            updatedAt: nowIso,
            completedAt: nowIso,
            expiresAt: nowIso,
          },
        };
      }

      const expiresAtIso = new Date(
        nowDate.getTime() + ANALYSIS_PAYLOAD_TTL_MS,
      ).toISOString();

      this.db
        .prepare(
          `INSERT INTO session_learning_analysis_jobs (
            session_id, learning_path_id, status, transcript_payload,
            attempt_count, next_retry_at, lease_expires_at, expires_at,
            completed_at, error_code, created_at, updated_at
          ) VALUES (?, ?, 'queued', ?, 0, ?, NULL, ?, NULL, NULL, ?, ?)`,
        )
        .run(
          finalizedSession.id,
          finalizedSession.learningPathId,
          JSON.stringify(classification.messages),
          nowIso,
          expiresAtIso,
          nowIso,
          nowIso,
        );

      return {
        session: finalizedSession,
        analysis: {
          sessionId: finalizedSession.id,
          learningPathId: finalizedSession.learningPathId,
          status: "queued",
          attemptCount: 0,
          errorCode: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          completedAt: null,
          expiresAt: expiresAtIso,
        },
      };
    })();
  }

  /**
   * Expire jobs whose temporary transcript payload exceeded the 24-hour TTL,
   * clearing `transcript_payload` immediately while keeping minimal status metadata.
   */
  expireOverdueJobs(): number {
    return this.db.transaction((): number => {
      const nowIso = this.nowProvider().toISOString();
      const result = this.db
        .prepare(
          `UPDATE session_learning_analysis_jobs
           SET status = 'failed',
               transcript_payload = NULL,
               next_retry_at = NULL,
               lease_expires_at = NULL,
               completed_at = COALESCE(completed_at, ?),
               error_code = 'PAYLOAD_EXPIRED',
               updated_at = ?
           WHERE status IN ('queued', 'processing')
             AND expires_at <= ?`,
        )
        .run(nowIso, nowIso, nowIso);
      return Number(result.changes);
    })();
  }

  /**
   * Recover abandoned `processing` jobs whose lease expired (e.g., after process crash/restart).
   */
  recoverAbandonedProcessingJobs(
    maxAttempts: number = ANALYSIS_MAX_ATTEMPTS,
  ): { requeuedCount: number; failedCount: number } {
    return this.db.transaction(() => {
      const nowIso = this.nowProvider().toISOString();

      const failedResult = this.db
        .prepare(
          `UPDATE session_learning_analysis_jobs
           SET status = 'failed',
               transcript_payload = NULL,
               next_retry_at = NULL,
               lease_expires_at = NULL,
               completed_at = ?,
               error_code = 'MAX_ATTEMPTS_EXCEEDED',
               updated_at = ?
           WHERE status = 'processing'
             AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
             AND attempt_count >= ?`,
        )
        .run(nowIso, nowIso, nowIso, maxAttempts);

      const requeuedResult = this.db
        .prepare(
          `UPDATE session_learning_analysis_jobs
           SET status = 'queued',
               lease_expires_at = NULL,
               next_retry_at = ?,
               updated_at = ?
           WHERE status = 'processing'
             AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
             AND attempt_count < ?
             AND expires_at > ?`,
        )
        .run(nowIso, nowIso, nowIso, maxAttempts, nowIso);

      return {
        requeuedCount: Number(requeuedResult.changes),
        failedCount: Number(failedResult.changes),
      };
    })();
  }

  /**
   * Atomically claim the next due `queued` job with an exclusive processing lease.
   */
  claimNextDueJob(
    leaseMs: number = ANALYSIS_LEASE_MS,
  ): ClaimedSessionAnalysisJob | null {
    return this.db.transaction((): ClaimedSessionAnalysisJob | null => {
      const nowDate = this.nowProvider();
      const nowIso = nowDate.toISOString();
      const leaseExpiresIso = new Date(
        nowDate.getTime() + leaseMs,
      ).toISOString();

      const candidate = this.db
        .prepare(
          `SELECT
             j.session_id,
             j.learning_path_id,
             j.transcript_payload,
             j.attempt_count,
             j.expires_at,
             s.topic AS session_topic,
             s.target_language,
             s.support_language,
             s.cefr_level,
             s.correction_mode
           FROM session_learning_analysis_jobs j
           INNER JOIN practice_sessions s
             ON s.id = j.session_id
            AND s.learning_path_id = j.learning_path_id
           WHERE j.status = 'queued'
             AND (j.next_retry_at IS NULL OR j.next_retry_at <= ?)
             AND j.expires_at > ?
             AND s.status IN ('completed', 'cancelled')
           ORDER BY j.created_at ASC, j.session_id ASC
           LIMIT 1`,
        )
        .get(nowIso, nowIso) as ClaimedJobJoinRow | undefined;

      if (!candidate) {
        return null;
      }

      const transcript = parseStoredTranscript(candidate.transcript_payload);
      if (!transcript) {
        this.db
          .prepare(
            `UPDATE session_learning_analysis_jobs
             SET status = 'failed',
                 transcript_payload = NULL,
                 next_retry_at = NULL,
                 lease_expires_at = NULL,
                 completed_at = ?,
                 error_code = 'INVALID_PROPOSAL',
                 updated_at = ?
             WHERE session_id = ? AND status = 'queued'`,
          )
          .run(nowIso, nowIso, candidate.session_id);
        return null;
      }

      const nextAttempt = Number(candidate.attempt_count) + 1;
      const updateResult = this.db
        .prepare(
          `UPDATE session_learning_analysis_jobs
           SET status = 'processing',
               attempt_count = ?,
               lease_expires_at = ?,
               next_retry_at = NULL,
               updated_at = ?
           WHERE session_id = ? AND status = 'queued'`,
        )
        .run(nextAttempt, leaseExpiresIso, nowIso, candidate.session_id);

      if (Number(updateResult.changes) === 0) {
        return null;
      }

      return {
        sessionId: candidate.session_id,
        learningPathId: candidate.learning_path_id,
        attemptCount: nextAttempt,
        expiresAt: candidate.expires_at,
        sessionTopic: candidate.session_topic,
        targetLanguage: candidate.target_language,
        supportLanguage: candidate.support_language,
        cefrLevel: candidate.cefr_level,
        correctionMode: candidate.correction_mode,
        transcript,
      };
    })();
  }

  /**
   * Atomically validate and apply a model proposal, persist new observations
   * and evidence rows, mark the job `completed`, and clear `transcript_payload`.
   *
   * Rejects any invalid, cross-path, duplicate, or inactive observation ID so
   * partial untrusted output can never be written.
   */
  applyProposalAndComplete(
    sessionId: string,
    learningPathId: string,
    rawProposal: LearningAnalysisProposal,
  ): boolean {
    const validated = learningAnalysisProposalSchema.safeParse(rawProposal);
    if (!validated.success) {
      throw new LearningAnalysisProviderError(
        "INVALID_PROPOSAL",
        "Analysis proposal failed strict server-side schema validation",
        false,
      );
    }
    const proposal = validated.data;

    return this.db.transaction((): boolean => {
      const jobRow = this.db
        .prepare(
          `SELECT session_id, learning_path_id, status
           FROM session_learning_analysis_jobs
           WHERE session_id = ?`,
        )
        .get(sessionId) as
        | {
            session_id: string;
            learning_path_id: string;
            status: SessionLearningAnalysisStatus;
          }
        | undefined;

      if (
        !jobRow ||
        jobRow.status !== "processing" ||
        jobRow.learning_path_id !== learningPathId
      ) {
        return false;
      }

      const sessionRow = this.db
        .prepare(
          `SELECT id, learning_path_id, status
           FROM practice_sessions
           WHERE id = ? AND learning_path_id = ?`,
        )
        .get(sessionId, learningPathId) as
        | { id: string; learning_path_id: string; status: PracticeSessionStatus }
        | undefined;

      if (
        !sessionRow ||
        (sessionRow.status !== "completed" && sessionRow.status !== "cancelled")
      ) {
        return false;
      }

      // Validate every referenced existing observation BEFORE any mutation.
      const seenExistingIds = new Set<string>();
      const findObsStmt = this.db.prepare(
        `SELECT id, learning_path_id, status
         FROM learning_observations
         WHERE id = ?`,
      );
      const findExistingEvidenceStmt = this.db.prepare(
        `SELECT 1 AS found
         FROM learning_observation_evidence
         WHERE observation_id = ? AND session_id = ?`,
      );

      for (const entry of proposal.evidenceForExistingObservations) {
        if (seenExistingIds.has(entry.observationId)) {
          throw new LearningAnalysisProviderError(
            "INVALID_PROPOSAL",
            "Analysis proposal referenced the same observation ID multiple times",
            false,
          );
        }
        seenExistingIds.add(entry.observationId);

        const obs = findObsStmt.get(entry.observationId) as
          | {
              id: string;
              learning_path_id: string;
              status: LearningObservationStatus;
            }
          | undefined;

        if (!obs || obs.learning_path_id !== learningPathId) {
          throw new LearningAnalysisProviderError(
            "INVALID_PROPOSAL",
            "Analysis proposal referenced an observation outside this learning path",
            false,
          );
        }

        if (obs.status !== "active") {
          throw new LearningAnalysisProviderError(
            "INVALID_PROPOSAL",
            "Analysis proposal attempted to add evidence to a non-active observation",
            false,
          );
        }

        const alreadyLinked = findExistingEvidenceStmt.get(
          entry.observationId,
          sessionId,
        ) as { found: number } | undefined;
        if (alreadyLinked) {
          throw new LearningAnalysisProviderError(
            "INVALID_PROPOSAL",
            "Analysis proposal attempted to duplicate session evidence on an observation",
            false,
          );
        }
      }

      const nowIso = this.nowProvider().toISOString();

      const insertObsStmt = this.db.prepare(
        `INSERT INTO learning_observations (
          id, learning_path_id, kind, title, description,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
      );
      const insertEvidenceStmt = this.db.prepare(
        `INSERT INTO learning_observation_evidence (
          observation_id, session_id, learning_path_id, note, observed_at
        ) VALUES (?, ?, ?, ?, ?)`,
      );
      const touchObsStmt = this.db.prepare(
        `UPDATE learning_observations
         SET updated_at = ?
         WHERE id = ? AND learning_path_id = ? AND status = 'active'`,
      );

      for (const created of proposal.newObservations) {
        const observationId = randomUUID();
        insertObsStmt.run(
          observationId,
          learningPathId,
          created.kind,
          created.title,
          created.description,
          nowIso,
          nowIso,
        );
        insertEvidenceStmt.run(
          observationId,
          sessionId,
          learningPathId,
          created.evidenceNote,
          nowIso,
        );
      }

      for (const entry of proposal.evidenceForExistingObservations) {
        insertEvidenceStmt.run(
          entry.observationId,
          sessionId,
          learningPathId,
          entry.evidenceNote,
          nowIso,
        );
        touchObsStmt.run(nowIso, entry.observationId, learningPathId);
      }

      const completeResult = this.db
        .prepare(
          `UPDATE session_learning_analysis_jobs
           SET status = 'completed',
               transcript_payload = NULL,
               next_retry_at = NULL,
               lease_expires_at = NULL,
               completed_at = ?,
               error_code = NULL,
               updated_at = ?
           WHERE session_id = ? AND status = 'processing'`,
        )
        .run(nowIso, nowIso, sessionId);

      if (Number(completeResult.changes) !== 1) {
        throw new Error(
          `Failed to mark analysis job ${sessionId} completed atomically`,
        );
      }

      return true;
    })();
  }

  /**
   * Record a failed processing attempt, either scheduling a bounded retry or
   * marking the job terminally `failed` and clearing `transcript_payload`.
   */
  recordAttemptFailure(
    sessionId: string,
    errorCode: string,
    retryable: boolean,
    retryDelayMs: number,
    maxAttempts: number = ANALYSIS_MAX_ATTEMPTS,
  ): SessionLearningAnalysisJob | null {
    return this.db.transaction((): SessionLearningAnalysisJob | null => {
      const row = this.db
        .prepare(
          `SELECT session_id, learning_path_id, status, attempt_count, expires_at
           FROM session_learning_analysis_jobs
           WHERE session_id = ?`,
        )
        .get(sessionId) as
        | {
            session_id: string;
            learning_path_id: string;
            status: SessionLearningAnalysisStatus;
            attempt_count: number;
            expires_at: string;
          }
        | undefined;

      if (!row || row.status !== "processing") {
        return null;
      }

      const nowDate = this.nowProvider();
      const nowIso = nowDate.toISOString();
      const nextRetryDate = new Date(nowDate.getTime() + retryDelayMs);
      const nextRetryIso = nextRetryDate.toISOString();
      const expiresAtMs = Date.parse(row.expires_at);

      const shouldFailTerminally =
        !retryable ||
        Number(row.attempt_count) >= maxAttempts ||
        nextRetryDate.getTime() >= expiresAtMs;

      if (shouldFailTerminally) {
        this.db
          .prepare(
            `UPDATE session_learning_analysis_jobs
             SET status = 'failed',
                 transcript_payload = NULL,
                 next_retry_at = NULL,
                 lease_expires_at = NULL,
                 completed_at = ?,
                 error_code = ?,
                 updated_at = ?
             WHERE session_id = ? AND status = 'processing'`,
          )
          .run(nowIso, errorCode, nowIso, sessionId);
      } else {
        this.db
          .prepare(
            `UPDATE session_learning_analysis_jobs
             SET status = 'queued',
                 next_retry_at = ?,
                 lease_expires_at = NULL,
                 error_code = ?,
                 updated_at = ?
             WHERE session_id = ? AND status = 'processing'`,
          )
          .run(nextRetryIso, errorCode, nowIso, sessionId);
      }

      return this.findBySessionId(sessionId);
    })();
  }
}
