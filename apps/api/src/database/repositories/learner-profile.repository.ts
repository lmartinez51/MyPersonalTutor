import { randomUUID } from "node:crypto";
import {
  INITIAL_LEARNING_PATH_LANGUAGES,
  type LearnerProfile,
  type LearnerProfileWithPaths,
  type LearningPath,
} from "@mypersonaltutor/shared";
import type { SqliteDatabase } from "../connection.js";
import { normalizeLanguageLabel } from "../language-utils.js";

interface LearnerProfileRow {
  id: string;
  display_name: string;
  support_language: string;
  created_at: string;
  updated_at: string;
}

export interface CreateLearnerProfileInput {
  displayName: string;
  supportLanguage: string;
}

export interface UpdateLearnerProfileInput {
  displayName?: string | undefined;
  supportLanguage?: string | undefined;
}

const DEFAULT_PATH_CORRECTION_MODE = "important-mistakes-only" as const;

function mapRow(row: LearnerProfileRow): LearnerProfile {
  return {
    id: row.id,
    displayName: row.display_name,
    supportLanguage: row.support_language,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** SQLite persistence repository for normalized learner profiles. */
export class LearnerProfileRepository {
  constructor(private readonly db: SqliteDatabase) {}

  /**
   * Create a learner profile and atomically provision its initial independent
   * learning paths (English and Portuguese) with unselected CEFR levels.
   */
  createWithInitialPaths(
    input: CreateLearnerProfileInput,
  ): LearnerProfileWithPaths {
    const id = randomUUID();
    const now = new Date().toISOString();
    const supportLanguage = normalizeLanguageLabel(input.supportLanguage);

    return this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO learner_profiles (
            id, display_name, support_language, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(id, input.displayName, supportLanguage, now, now);

      const insertPath = this.db.prepare(
        `INSERT INTO learning_paths (
          id, learner_id, target_language, cefr_level,
          correction_mode, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );

      const learningPaths: LearningPath[] = INITIAL_LEARNING_PATH_LANGUAGES.map(
        (language) => {
          const pathId = randomUUID();
          insertPath.run(
            pathId,
            id,
            language,
            null,
            DEFAULT_PATH_CORRECTION_MODE,
            now,
            now,
          );
          return {
            id: pathId,
            learnerId: id,
            targetLanguage: language,
            cefrLevel: null,
            correctionMode: DEFAULT_PATH_CORRECTION_MODE,
            createdAt: now,
            updatedAt: now,
          };
        },
      );

      return {
        id,
        displayName: input.displayName,
        supportLanguage,
        createdAt: now,
        updatedAt: now,
        learningPaths,
      };
    })();
  }

  /** Create a learner profile (along with its initial learning paths) and return the profile record. */
  create(input: CreateLearnerProfileInput): LearnerProfile {
    const { learningPaths: _initialPaths, ...profile } =
      this.createWithInitialPaths(input);
    return profile;
  }

  findById(id: string): LearnerProfile | null {
    const row = this.db
      .prepare(
        `SELECT id, display_name, support_language, created_at, updated_at
         FROM learner_profiles
         WHERE id = ?`,
      )
      .get(id) as LearnerProfileRow | undefined;

    return row ? mapRow(row) : null;
  }

  list(): LearnerProfile[] {
    const rows = this.db
      .prepare(
        `SELECT id, display_name, support_language, created_at, updated_at
         FROM learner_profiles
         ORDER BY created_at DESC, id ASC`,
      )
      .all() as LearnerProfileRow[];

    return rows.map(mapRow);
  }

  update(id: string, patch: UpdateLearnerProfileInput): LearnerProfile | null {
    const existing = this.findById(id);
    if (!existing) {
      return null;
    }

    const updated: LearnerProfile = {
      id: existing.id,
      displayName: patch.displayName ?? existing.displayName,
      supportLanguage:
        patch.supportLanguage !== undefined
          ? normalizeLanguageLabel(patch.supportLanguage)
          : existing.supportLanguage,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
    };

    this.db
      .prepare(
        `UPDATE learner_profiles
         SET display_name = ?,
             support_language = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(updated.displayName, updated.supportLanguage, updated.updatedAt, id);

    return updated;
  }

  delete(id: string): boolean {
    const result = this.db
      .prepare("DELETE FROM learner_profiles WHERE id = ?")
      .run(id);
    return result.changes > 0;
  }
}
