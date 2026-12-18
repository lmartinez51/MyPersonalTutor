import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { closeDatabase, openDatabase } from "../src/database/connection.js";
import { runMigrations } from "../src/database/migrations/index.js";
import { LearnerProfileRepository } from "../src/database/repositories/learner-profile.repository.js";
import { LearningPathRepository } from "../src/database/repositories/learning-path.repository.js";
import { PracticeSessionRepository } from "../src/database/repositories/practice-session.repository.js";
import { ConflictError } from "../src/plugins/error-handler.js";

test("LearnerProfileRepository, LearningPathRepository, and PracticeSessionRepository perform normalized CRUD", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "mpt-repo-test-"));
  const db = openDatabase(join(tempRoot, "repo.sqlite"));

  try {
    runMigrations(db);
    const learners = new LearnerProfileRepository(db);
    const learningPaths = new LearningPathRepository(db);
    const sessions = new PracticeSessionRepository(db);

    // Create learner atomically provisions English & Portuguese paths with unselected CEFR
    const createdLearner = learners.createWithInitialPaths({
      displayName: "Ana",
      supportLanguage: "Spanish",
    });
    assert.ok(createdLearner.id);
    assert.equal(createdLearner.displayName, "Ana");
    assert.equal(createdLearner.supportLanguage, "Spanish");
    assert.deepEqual(
      createdLearner.learningPaths.map((p) => p.targetLanguage),
      ["English", "Portuguese"],
    );
    assert.equal(createdLearner.learningPaths[0]!.cefrLevel, null);
    assert.equal(createdLearner.learningPaths[1]!.cefrLevel, null);

    // Read & List learner
    const fetchedLearner = learners.findById(createdLearner.id);
    assert.equal(fetchedLearner?.displayName, "Ana");
    assert.equal(learners.list().length, 1);

    // Update learner profile only
    const updatedLearner = learners.update(createdLearner.id, {
      displayName: "Ana Sofia",
    });
    assert.ok(updatedLearner);
    assert.equal(updatedLearner.displayName, "Ana Sofia");
    assert.equal(updatedLearner.supportLanguage, "Spanish");

    // Independent learning path updates
    const englishPath = createdLearner.learningPaths[0]!;
    const portuguesePath = createdLearner.learningPaths[1]!;

    const updatedEnglish = learningPaths.updateForLearner(
      createdLearner.id,
      englishPath.id,
      { cefrLevel: "B1", correctionMode: "after-every-reply" },
    );
    assert.ok(updatedEnglish);
    assert.equal(updatedEnglish.cefrLevel, "B1");
    assert.equal(updatedEnglish.correctionMode, "after-every-reply");

    // Portuguese remains untouched
    const reloadedPortuguese = learningPaths.findByIdForLearner(
      createdLearner.id,
      portuguesePath.id,
    );
    assert.ok(reloadedPortuguese);
    assert.equal(reloadedPortuguese.cefrLevel, null);
    assert.equal(reloadedPortuguese.correctionMode, "important-mistakes-only");

    // Duplicate target language for same learner rejected case-insensitively
    assert.throws(
      () =>
        learningPaths.create({
          learnerId: createdLearner.id,
          targetLanguage: "english",
        }),
      ConflictError,
    );

    // Another learner can independently hold English and cannot read Ana's paths
    const secondLearner = learners.createWithInitialPaths({
      displayName: "Carlos",
      supportLanguage: "Spanish",
    });
    assert.equal(
      learningPaths.findByIdForLearner(secondLearner.id, englishPath.id),
      null,
    );

    // Session CRUD linked to both learner and learning path
    const createdSession = sessions.create({
      learnerId: createdLearner.id,
      learningPathId: updatedEnglish.id,
      topic: "Ordering at a bakery",
      targetLanguage: updatedEnglish.targetLanguage,
      supportLanguage: updatedLearner.supportLanguage,
      cefrLevel: updatedEnglish.cefrLevel!,
      correctionMode: updatedEnglish.correctionMode,
    });
    assert.equal(createdSession.learningPathId, updatedEnglish.id);
    assert.equal(createdSession.status, "planned");
    assert.equal(createdSession.endedAt, null);

    const updatedSession = sessions.update(createdSession.id, {
      status: "completed",
      summaryNotes: "Practiced polite requests.",
    });
    assert.ok(updatedSession);
    assert.equal(updatedSession.status, "completed");
    assert.ok(updatedSession.endedAt);
    assert.equal(updatedSession.summaryNotes, "Practiced polite requests.");

    // Filtering by learnerId and learningPathId
    assert.equal(
      sessions.list({ learningPathId: updatedEnglish.id }).length,
      1,
    );
    assert.equal(
      sessions.list({ learningPathId: portuguesePath.id }).length,
      0,
    );

    // Cascade delete when learner is removed
    assert.equal(learners.delete(createdLearner.id), true);
    assert.equal(learners.findById(createdLearner.id), null);
    assert.equal(learningPaths.listByLearner(createdLearner.id).length, 0);
    assert.equal(sessions.findById(createdSession.id), null);
    assert.equal(learners.delete(createdLearner.id), false);
  } finally {
    closeDatabase(db);
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
