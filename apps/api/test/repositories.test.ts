import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { closeDatabase, openDatabase } from "../src/database/connection.js";
import { runMigrations } from "../src/database/migrations/index.js";
import { LearnerProfileRepository } from "../src/database/repositories/learner-profile.repository.js";
import { PracticeSessionRepository } from "../src/database/repositories/practice-session.repository.js";

test("LearnerProfileRepository and PracticeSessionRepository perform full CRUD", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "mpt-repo-test-"));
  const db = openDatabase(join(tempRoot, "repo.sqlite"));

  try {
    runMigrations(db);
    const learners = new LearnerProfileRepository(db);
    const sessions = new PracticeSessionRepository(db);

    // Create
    const createdLearner = learners.create({
      displayName: "Ana",
      targetLanguage: "French",
      supportLanguage: "Spanish",
      cefrLevel: "A2",
      correctionMode: "important-mistakes-only",
    });
    assert.ok(createdLearner.id);
    assert.equal(createdLearner.displayName, "Ana");

    // Read & List
    const fetchedLearner = learners.findById(createdLearner.id);
    assert.deepEqual(fetchedLearner, createdLearner);
    assert.equal(learners.list().length, 1);

    // Update
    const updatedLearner = learners.update(createdLearner.id, {
      cefrLevel: "B1",
      correctionMode: "after-every-reply",
    });
    assert.ok(updatedLearner);
    assert.equal(updatedLearner.cefrLevel, "B1");
    assert.equal(updatedLearner.correctionMode, "after-every-reply");
    assert.equal(updatedLearner.targetLanguage, "French");

    // Session CRUD linked to learner
    const createdSession = sessions.create({
      learnerId: createdLearner.id,
      topic: "Ordering at a bakery",
      targetLanguage: updatedLearner.targetLanguage,
      supportLanguage: updatedLearner.supportLanguage,
      cefrLevel: updatedLearner.cefrLevel,
      correctionMode: updatedLearner.correctionMode,
    });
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
    assert.equal(sessions.list({ learnerId: createdLearner.id }).length, 1);

    // Cascade delete when learner is removed
    assert.equal(learners.delete(createdLearner.id), true);
    assert.equal(learners.findById(createdLearner.id), null);
    assert.equal(sessions.findById(createdSession.id), null);
    assert.equal(learners.delete(createdLearner.id), false);
  } finally {
    closeDatabase(db);
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
