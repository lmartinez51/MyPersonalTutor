import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildApp } from "../src/app.js";

test("learning and sessions routes support CRUD and consistent error handling", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "mpt-routes-test-"));
  const app = buildApp({
    databasePath: join(tempRoot, "routes.sqlite"),
    logger: false,
  });

  try {
    // 1. Unknown route -> consistent 404 error envelope
    const unknownRes = await app.inject({
      method: "GET",
      url: "/api/does-not-exist",
    });
    assert.equal(unknownRes.statusCode, 404);
    assert.equal(unknownRes.json().error.code, "ROUTE_NOT_FOUND");

    // 2. Malformed JSON -> 400 INVALID_JSON
    const badJsonRes = await app.inject({
      method: "POST",
      url: "/api/learners",
      headers: { "content-type": "application/json" },
      payload: "{not-valid-json",
    });
    assert.equal(badJsonRes.statusCode, 400);
    assert.equal(badJsonRes.json().error.code, "INVALID_JSON");

    // 3. Zod validation failure -> 400 VALIDATION_ERROR with field details
    const invalidLearnerRes = await app.inject({
      method: "POST",
      url: "/api/learners",
      payload: {
        displayName: "",
        targetLanguage: "Spanish",
        supportLanguage: "English",
        cefrLevel: "Z9",
      },
    });
    assert.equal(invalidLearnerRes.statusCode, 400);
    const invalidBody = invalidLearnerRes.json();
    assert.equal(invalidBody.error.code, "VALIDATION_ERROR");
    assert.ok(Array.isArray(invalidBody.error.details));
    assert.ok(invalidBody.error.details.length >= 2);

    // 4. Create learner -> 201
    const createLearnerRes = await app.inject({
      method: "POST",
      url: "/api/learners",
      payload: {
        displayName: "Leo",
        targetLanguage: "Japanese",
        supportLanguage: "English",
        cefrLevel: "A1",
      },
    });
    assert.equal(createLearnerRes.statusCode, 201);
    const learner = createLearnerRes.json().data;
    assert.equal(learner.displayName, "Leo");
    assert.equal(learner.correctionMode, "important-mistakes-only");

    // 5. Empty PATCH -> 400 VALIDATION_ERROR
    const emptyPatchRes = await app.inject({
      method: "PATCH",
      url: `/api/learners/${learner.id}`,
      payload: {},
    });
    assert.equal(emptyPatchRes.statusCode, 400);
    assert.equal(emptyPatchRes.json().error.code, "VALIDATION_ERROR");

    // 6. Create session for missing learner -> 404 NOT_FOUND
    const missingLearnerSession = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId: "00000000-0000-4000-8000-000000000000",
        topic: "Greetings",
      },
    });
    assert.equal(missingLearnerSession.statusCode, 404);
    assert.equal(missingLearnerSession.json().error.code, "NOT_FOUND");

    // 7. Create, update, list, delete session
    const createSessionRes = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId: learner.id,
        topic: "Self-introductions",
      },
    });
    assert.equal(createSessionRes.statusCode, 201);
    const session = createSessionRes.json().data;
    assert.equal(session.targetLanguage, "Japanese");
    assert.equal(session.cefrLevel, "A1");

    const patchSessionRes = await app.inject({
      method: "PATCH",
      url: `/api/sessions/${session.id}`,
      payload: {
        status: "completed",
        summaryNotes: "Reviewed polite greetings.",
      },
    });
    assert.equal(patchSessionRes.statusCode, 200);
    assert.equal(patchSessionRes.json().data.status, "completed");

    const listSessionsRes = await app.inject({
      method: "GET",
      url: `/api/sessions?learnerId=${learner.id}`,
    });
    assert.equal(listSessionsRes.statusCode, 200);
    assert.equal(listSessionsRes.json().data.length, 1);

    const deleteSessionRes = await app.inject({
      method: "DELETE",
      url: `/api/sessions/${session.id}`,
    });
    assert.equal(deleteSessionRes.statusCode, 204);

    // 8. Delete learner -> 204, then GET -> 404
    const deleteLearnerRes = await app.inject({
      method: "DELETE",
      url: `/api/learners/${learner.id}`,
    });
    assert.equal(deleteLearnerRes.statusCode, 204);

    const getMissingRes = await app.inject({
      method: "GET",
      url: `/api/learners/${learner.id}`,
    });
    assert.equal(getMissingRes.statusCode, 404);
    assert.equal(getMissingRes.json().error.code, "NOT_FOUND");
  } finally {
    await app.close();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
