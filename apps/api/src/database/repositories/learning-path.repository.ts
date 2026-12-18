import { randomUUID } from "node:crypto";
import type {
  LearnerLevel,
  LearningPath,
  SupportedCorrectionMode,
} from "@mypersonaltutor/shared";
import { ConflictError } from "../../plugins/error-handler.js";
import type { SqliteDatabase } from "../connection.js";
import { normalizeLanguageLabel } from "../language-utils.js";

interface LearningPathRow {
  id: string;
  learner_id: string;
  target_language: string;
  cefr_level: LearnerLevel | null;
  correction_mode: SupportedCorrectionMode;
  created_at: string;
  updated_at: string;
}

export interface CreateLearningPathInput {
  learnerId: string;
  targetLanguage: string;
  cefrLevel?: LearnerLevel | null | undefined;
  correctionMode?: SupportedCorrectionMode | undefined;
}

export interface UpdateLearningPathInput {
  cefrLevel?: LearnerLevel | null | undefined;
  correctionMode?: SupportedCorrectionMode | undefined;
}

function mapRow(row: LearningPathRow): LearningPath {
  return {
    id: row.id,
    learnerId: row.learner_id,
    targetLanguage: row.target_language,
    cefrLevel: row.cefr_level,
    correctionMode: row.correction_mode,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const message = error.message.toLowerCase();
  return (
    message.includes("unique constraint failed") ||
    message.includes("constraint_unique")
  );
}

/** SQLite persistence repository for per-language independent learning paths. */
export class LearningPathRepository {
  constructor(private readonly db: SqliteDatabase) {}

  create(input: CreateLearningPathInput): LearningPath {
    const id = randomUUID();
    const now = new Date().toISOString();
    const targetLanguage = normalizeLanguageLabel(input.targetLanguage);
    const cefrLevel = input.cefrLevel ?? null;
    const correctionMode = input.correctionMode ?? "important-mistakes-only";

    try {
      this.db
        .prepare(
          `INSERT INTO learning_paths (
            id, learner_id, target_language, cefr_level,
            correction_mode, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.learnerId,
          targetLanguage,
          cefrLevel,
          correctionMode,
          now,
          now,
        );
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictError(
          `A learning path for ${targetLanguage} already exists for this learner`,
        );
      }
      throw error;
    }

    return {
      id,
      learnerId: input.learnerId,
      targetLanguage,
      cefrLevel,
      correctionMode,
      createdAt: now,
      updatedAt: now,
    };
  }

  findById(id: string): LearningPath | null {
    const row = this.db
      .prepare(
        `SELECT id, learner_id, target_language, cefr_level,
                correction_mode, created_at, updated_at
         FROM learning_paths
         WHERE id = ?`,
      )
      .get(id) as LearningPathRow | undefined;

    return row ? mapRow(row) : null;
  }

  findByIdForLearner(learnerId: string, pathId: string): LearningPath | null {
    const row = this.db
      .prepare(
        `SELECT id, learner_id, target_language, cefr_level,
                correction_mode, created_at, updated_at
         FROM learning_paths
         WHERE id = ? AND learner_id = ?`,
      )
      .get(pathId, learnerId) as LearningPathRow | undefined;

    return row ? mapRow(row) : null;
  }

  listByLearner(learnerId: string): LearningPath[] {
    const rows = this.db
      .prepare(
        `SELECT id, learner_id, target_language, cefr_level,
                correction_mode, created_at, updated_at
         FROM learning_paths
         WHERE learner_id = ?
         ORDER BY
           CASE lower(target_language)
             WHEN 'english' THEN 0
             WHEN 'portuguese' THEN 1
             ELSE 2
           END ASC,
           lower(target_language) ASC,
           created_at ASC,
           id ASC`,
      )
      .all(learnerId) as LearningPathRow[];

    return rows.map(mapRow);
  }

  updateForLearner(
    learnerId: string,
    pathId: string,
    patch: UpdateLearningPathInput,
  ): LearningPath | null {
    const existing = this.findByIdForLearner(learnerId, pathId);
    if (!existing) {
      return null;
    }

    const updated: LearningPath = {
      ...existing,
      cefrLevel:
        patch.cefrLevel !== undefined ? patch.cefrLevel : existing.cefrLevel,
      correctionMode: patch.correctionMode ?? existing.correctionMode,
      updatedAt: new Date().toISOString(),
    };

    this.db
      .prepare(
        `UPDATE learning_paths
         SET cefr_level = ?,
             correction_mode = ?,
             updated_at = ?
         WHERE id = ? AND learner_id = ?`,
      )
      .run(
        updated.cefrLevel,
        updated.correctionMode,
        updated.updatedAt,
        pathId,
        learnerId,
      );

    return updated;
  }
}
