import { randomUUID } from "node:crypto";
import {
  INITIAL_LEARNING_PATH_LANGUAGES,
  type LearnerLevel,
  type PracticeSessionStatus,
  type SupportedCorrectionMode,
} from "@mypersonaltutor/shared";
import type { SqliteDatabase } from "../connection.js";
import { languageLookupKey, normalizeLanguageLabel } from "../language-utils.js";

interface LegacyLearnerRow {
  id: string;
  display_name: string;
  target_language: string;
  support_language: string;
  cefr_level: LearnerLevel;
  correction_mode: SupportedCorrectionMode;
  created_at: string;
  updated_at: string;
}

interface LegacySessionRow {
  id: string;
  learner_id: string;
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

interface TableColumnInfo {
  name: string;
}

/**
 * Forward-only migration introducing first-class `learning_paths` per learner,
 * preserving all legacy learner profiles and historical session snapshots,
 * linking every session to the path matching its historical target language,
 * ensuring initial English and Portuguese paths exist without inventing CEFR
 * levels, and removing obsolete profile-level learning columns.
 */
export const independentLearningPathsMigration = {
  version: 2,
  name: "002_independent_learning_paths",
  up(db: SqliteDatabase): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS learning_paths (
        id TEXT PRIMARY KEY,
        learner_id TEXT NOT NULL REFERENCES learner_profiles(id) ON DELETE CASCADE,
        target_language TEXT NOT NULL,
        cefr_level TEXT CHECK (
          cefr_level IS NULL OR cefr_level IN ('A1', 'A2', 'B1', 'B2', 'C1')
        ),
        correction_mode TEXT NOT NULL DEFAULT 'important-mistakes-only' CHECK (
          correction_mode IN ('after-every-reply', 'important-mistakes-only', 'end-of-session')
        ),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_learning_paths_learner_language_unique
        ON learning_paths(learner_id, lower(target_language));

      CREATE INDEX IF NOT EXISTS idx_learning_paths_learner_created
        ON learning_paths(learner_id, created_at ASC);
    `);

    const learnerColumns = db.pragma("table_info(learner_profiles)") as TableColumnInfo[];
    const hasLegacyLearnerColumns = learnerColumns.some(
      (col) => col.name === "target_language",
    );

    const insertPath = db.prepare(
      `INSERT INTO learning_paths (
        id, learner_id, target_language, cefr_level,
        correction_mode, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );

    const legacyLearners = hasLegacyLearnerColumns
      ? (db
          .prepare(
            `SELECT id, display_name, target_language, support_language,
                    cefr_level, correction_mode, created_at, updated_at
             FROM learner_profiles
             ORDER BY created_at ASC, id ASC`,
          )
          .all() as LegacyLearnerRow[])
      : [];

    const legacySessions = db
      .prepare(
        `SELECT id, learner_id, topic, status, target_language, support_language,
                cefr_level, correction_mode, summary_notes,
                started_at, ended_at, created_at, updated_at
         FROM practice_sessions
         ORDER BY created_at ASC, started_at ASC, id ASC`,
      )
      .all() as LegacySessionRow[];

    const sessionsByLearner = new Map<string, LegacySessionRow[]>();
    for (const session of legacySessions) {
      const list = sessionsByLearner.get(session.learner_id) ?? [];
      list.push(session);
      sessionsByLearner.set(session.learner_id, list);
    }

    const sessionToPathId = new Map<string, string>();
    const now = new Date().toISOString();

    for (const learner of legacyLearners) {
      const pathIdByKey = new Map<string, string>();

      // 1. Transfer the learner's existing profile-level target language, CEFR, and correction mode.
      const primaryLabel = normalizeLanguageLabel(learner.target_language);
      const primaryKey = languageLookupKey(primaryLabel);
      const primaryPathId = randomUUID();
      insertPath.run(
        primaryPathId,
        learner.id,
        primaryLabel,
        learner.cefr_level,
        learner.correction_mode,
        learner.created_at,
        learner.updated_at,
      );
      pathIdByKey.set(primaryKey, primaryPathId);

      // 2. Inspect historical sessions for this learner, preserving additional target languages.
      const learnerSessions = sessionsByLearner.get(learner.id) ?? [];
      const sessionsByLangKey = new Map<string, LegacySessionRow[]>();
      for (const session of learnerSessions) {
        const key = languageLookupKey(session.target_language);
        const bucket = sessionsByLangKey.get(key) ?? [];
        bucket.push(session);
        sessionsByLangKey.set(key, bucket);
      }

      for (const [langKey, langSessions] of sessionsByLangKey) {
        let pathId = pathIdByKey.get(langKey);
        if (!pathId) {
          // Reconstruct path settings from the latest historical session for this target language.
          const earliest = langSessions[0]!;
          const latest = langSessions[langSessions.length - 1]!;
          pathId = randomUUID();
          insertPath.run(
            pathId,
            learner.id,
            normalizeLanguageLabel(latest.target_language),
            latest.cefr_level,
            latest.correction_mode,
            earliest.created_at,
            latest.updated_at,
          );
          pathIdByKey.set(langKey, pathId);
        }

        for (const session of langSessions) {
          sessionToPathId.set(session.id, pathId);
        }
      }

      // 3. Ensure initial English and Portuguese paths exist without inventing CEFR values.
      for (const initialLanguage of INITIAL_LEARNING_PATH_LANGUAGES) {
        const key = languageLookupKey(initialLanguage);
        if (!pathIdByKey.has(key)) {
          const pathId = randomUUID();
          insertPath.run(
            pathId,
            learner.id,
            initialLanguage,
            null,
            "important-mistakes-only",
            now,
            now,
          );
          pathIdByKey.set(key, pathId);
        }
      }
    }

    // 4. Rebuild practice_sessions with a NOT NULL foreign key to learning_paths while preserving all rows and snapshots.
    db.exec(`
      CREATE TABLE practice_sessions_v2 (
        id TEXT PRIMARY KEY,
        learner_id TEXT NOT NULL REFERENCES learner_profiles(id) ON DELETE CASCADE,
        learning_path_id TEXT NOT NULL REFERENCES learning_paths(id) ON DELETE CASCADE,
        topic TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('planned', 'active', 'completed', 'cancelled')),
        target_language TEXT NOT NULL,
        support_language TEXT NOT NULL,
        cefr_level TEXT NOT NULL CHECK (cefr_level IN ('A1', 'A2', 'B1', 'B2', 'C1')),
        correction_mode TEXT NOT NULL CHECK (
          correction_mode IN ('after-every-reply', 'important-mistakes-only', 'end-of-session')
        ),
        summary_notes TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    const insertSessionV2 = db.prepare(
      `INSERT INTO practice_sessions_v2 (
        id, learner_id, learning_path_id, topic, status,
        target_language, support_language, cefr_level, correction_mode,
        summary_notes, started_at, ended_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const session of legacySessions) {
      const learningPathId = sessionToPathId.get(session.id);
      if (!learningPathId) {
        throw new Error(
          `Migration 002 failed: could not resolve learning_path_id for session ${session.id}`,
        );
      }
      insertSessionV2.run(
        session.id,
        session.learner_id,
        learningPathId,
        session.topic,
        session.status,
        session.target_language,
        session.support_language,
        session.cefr_level,
        session.correction_mode,
        session.summary_notes,
        session.started_at,
        session.ended_at,
        session.created_at,
        session.updated_at,
      );
    }

    db.exec(`
      DROP TABLE practice_sessions;
      ALTER TABLE practice_sessions_v2 RENAME TO practice_sessions;

      CREATE INDEX IF NOT EXISTS idx_practice_sessions_learner_created
        ON practice_sessions(learner_id, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_practice_sessions_path_created
        ON practice_sessions(learning_path_id, created_at DESC);
    `);

    // 5. Drop obsolete profile-level learning columns safely (SQLite 3.35+ / verified 3.54.1).
    if (hasLegacyLearnerColumns) {
      db.exec(`
        ALTER TABLE learner_profiles DROP COLUMN target_language;
        ALTER TABLE learner_profiles DROP COLUMN cefr_level;
        ALTER TABLE learner_profiles DROP COLUMN correction_mode;
      `);
    }
  },
};
