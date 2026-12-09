import { randomUUID } from "node:crypto";
import type {
  LearnerLevel,
  LearnerProfile,
  SupportedCorrectionMode,
} from "@mypersonaltutor/shared";
import type { SqliteDatabase } from "../connection.js";

interface LearnerProfileRow {
  id: string;
  display_name: string;
  target_language: string;
  support_language: string;
  cefr_level: LearnerLevel;
  correction_mode: SupportedCorrectionMode;
  created_at: string;
  updated_at: string;
}

export interface CreateLearnerProfileInput {
  displayName: string;
  targetLanguage: string;
  supportLanguage: string;
  cefrLevel: LearnerLevel;
  correctionMode: SupportedCorrectionMode;
}

export interface UpdateLearnerProfileInput {
  displayName?: string | undefined;
  targetLanguage?: string | undefined;
  supportLanguage?: string | undefined;
  cefrLevel?: LearnerLevel | undefined;
  correctionMode?: SupportedCorrectionMode | undefined;
}

function mapRow(row: LearnerProfileRow): LearnerProfile {
  return {
    id: row.id,
    displayName: row.display_name,
    targetLanguage: row.target_language,
    supportLanguage: row.support_language,
    cefrLevel: row.cefr_level,
    correctionMode: row.correction_mode,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** SQLite persistence repository for learner profiles and tutor preferences. */
export class LearnerProfileRepository {
  constructor(private readonly db: SqliteDatabase) {}

  create(input: CreateLearnerProfileInput): LearnerProfile {
    const id = randomUUID();
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO learner_profiles (
          id, display_name, target_language, support_language,
          cefr_level, correction_mode, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.displayName,
        input.targetLanguage,
        input.supportLanguage,
        input.cefrLevel,
        input.correctionMode,
        now,
        now,
      );

    return {
      id,
      displayName: input.displayName,
      targetLanguage: input.targetLanguage,
      supportLanguage: input.supportLanguage,
      cefrLevel: input.cefrLevel,
      correctionMode: input.correctionMode,
      createdAt: now,
      updatedAt: now,
    };
  }

  findById(id: string): LearnerProfile | null {
    const row = this.db
      .prepare(
        `SELECT id, display_name, target_language, support_language,
                cefr_level, correction_mode, created_at, updated_at
         FROM learner_profiles
         WHERE id = ?`,
      )
      .get(id) as LearnerProfileRow | undefined;

    return row ? mapRow(row) : null;
  }

  list(): LearnerProfile[] {
    const rows = this.db
      .prepare(
        `SELECT id, display_name, target_language, support_language,
                cefr_level, correction_mode, created_at, updated_at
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
      targetLanguage: patch.targetLanguage ?? existing.targetLanguage,
      supportLanguage: patch.supportLanguage ?? existing.supportLanguage,
      cefrLevel: patch.cefrLevel ?? existing.cefrLevel,
      correctionMode: patch.correctionMode ?? existing.correctionMode,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
    };

    this.db
      .prepare(
        `UPDATE learner_profiles
         SET display_name = ?,
             target_language = ?,
             support_language = ?,
             cefr_level = ?,
             correction_mode = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        updated.displayName,
        updated.targetLanguage,
        updated.supportLanguage,
        updated.cefrLevel,
        updated.correctionMode,
        updated.updatedAt,
        id,
      );

    return updated;
  }

  delete(id: string): boolean {
    const result = this.db
      .prepare("DELETE FROM learner_profiles WHERE id = ?")
      .run(id);
    return result.changes > 0;
  }
}
