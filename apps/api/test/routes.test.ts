import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { LearningPath } from "@mypersonaltutor/shared";
import { buildApp } from "../src/app.js";

test("learning, learning-path, and session routes enforce normalization, ownership, and authoritative snapshots", async () => {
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

    // 3. Zod validation failure -> 400 VALIDATION_ERROR
    const invalidLearnerRes = await app.inject({
      method: "POST",
      url: "/api/learners",
      payload: {
        displayName: "",
        supportLanguage: "X",
      },
    });
    assert.equal(invalidLearnerRes.statusCode, 400);
    const invalidBody = invalidLearnerRes.json();
    assert.equal(invalidBody.error.code, "VALIDATION_ERROR");
    assert.ok(Array.isArray(invalidBody.error.details));
    assert.ok(invalidBody.error.details.length >= 2);

    // 4. Create learner -> 201 with default Spanish supportLanguage and initial English/Portuguese paths (null CEFR)
    const createLearnerRes = await app.inject({
      method: "POST",
      url: "/api/learners",
      payload: {
        displayName: "Mateo",
      },
    });
    assert.equal(createLearnerRes.statusCode, 201);
    const learner = createLearnerRes.json().data as {
      id: string;
      displayName: string;
      supportLanguage: string;
      learningPaths: LearningPath[];
    };
    assert.equal(learner.displayName, "Mateo");
    assert.equal(learner.supportLanguage, "Spanish");
    assert.deepEqual(
      learner.learningPaths.map((p) => p.targetLanguage),
      ["English", "Portuguese"],
    );
    assert.equal(learner.learningPaths[0]!.cefrLevel, null);
    assert.equal(learner.learningPaths[1]!.cefrLevel, null);

    const englishPath = learner.learningPaths[0]!;
    const portuguesePath = learner.learningPaths[1]!;

    // 5. Empty PATCH on learner or path -> 400 VALIDATION_ERROR
    const emptyLearnerPatch = await app.inject({
      method: "PATCH",
      url: `/api/learners/${learner.id}`,
      payload: {},
    });
    assert.equal(emptyLearnerPatch.statusCode, 400);
    assert.equal(emptyLearnerPatch.json().error.code, "VALIDATION_ERROR");

    const emptyPathPatch = await app.inject({
      method: "PATCH",
      url: `/api/learners/${learner.id}/paths/${englishPath.id}`,
      payload: {},
    });
    assert.equal(emptyPathPatch.statusCode, 400);
    assert.equal(emptyPathPatch.json().error.code, "VALIDATION_ERROR");

    // 6. Session creation rejected while active path has null CEFR
    const unconfiguredSessionRes = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId: learner.id,
        learningPathId: englishPath.id,
        topic: "Ordering coffee",
      },
    });
    assert.equal(unconfiguredSessionRes.statusCode, 400);
    assert.equal(unconfiguredSessionRes.json().error.code, "VALIDATION_ERROR");

    // 7. Configure English path independently; Portuguese path stays untouched
    const patchEnglishRes = await app.inject({
      method: "PATCH",
      url: `/api/learners/${learner.id}/paths/${englishPath.id}`,
      payload: {
        cefrLevel: "B1",
        correctionMode: "after-every-reply",
      },
    });
    assert.equal(patchEnglishRes.statusCode, 200);
    assert.equal(patchEnglishRes.json().data.cefrLevel, "B1");
    assert.equal(
      patchEnglishRes.json().data.correctionMode,
      "after-every-reply",
    );

    const getPortugueseRes = await app.inject({
      method: "GET",
      url: `/api/learners/${learner.id}/paths/${portuguesePath.id}`,
    });
    assert.equal(getPortugueseRes.statusCode, 200);
    assert.equal(getPortugueseRes.json().data.cefrLevel, null);
    assert.equal(
      getPortugueseRes.json().data.correctionMode,
      "important-mistakes-only",
    );

    // Configure Portuguese path with different settings
    const patchPortugueseRes = await app.inject({
      method: "PATCH",
      url: `/api/learners/${learner.id}/paths/${portuguesePath.id}`,
      payload: {
        cefrLevel: "A1",
        correctionMode: "end-of-session",
      },
    });
    assert.equal(patchPortugueseRes.statusCode, 200);
    assert.equal(patchPortugueseRes.json().data.cefrLevel, "A1");
    assert.equal(patchPortugueseRes.json().data.correctionMode, "end-of-session");

    // 8. Cross-learner path access rejected (404)
    const otherLearnerRes = await app.inject({
      method: "POST",
      url: "/api/learners",
      payload: { displayName: "Sofia", supportLanguage: "Spanish" },
    });
    assert.equal(otherLearnerRes.statusCode, 201);
    const otherLearner = otherLearnerRes.json().data as {
      id: string;
      learningPaths: LearningPath[];
    };

    const crossGetRes = await app.inject({
      method: "GET",
      url: `/api/learners/${otherLearner.id}/paths/${englishPath.id}`,
    });
    assert.equal(crossGetRes.statusCode, 404);
    assert.equal(crossGetRes.json().error.code, "NOT_FOUND");

    const crossPatchRes = await app.inject({
      method: "PATCH",
      url: `/api/learners/${otherLearner.id}/paths/${englishPath.id}`,
      payload: { cefrLevel: "C1" },
    });
    assert.equal(crossPatchRes.statusCode, 404);

    const crossSessionRes = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId: otherLearner.id,
        learningPathId: englishPath.id,
        topic: "Cross-learner attempt",
      },
    });
    assert.equal(crossSessionRes.statusCode, 404);
    assert.equal(crossSessionRes.json().error.code, "NOT_FOUND");

    // 9. Create session ignores client-supplied overrides and persists server-owned snapshots
    const createEnglishSessionRes = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId: learner.id,
        learningPathId: englishPath.id,
        topic: "Job interview practice",
        targetLanguage: "Klingon",
        supportLanguage: "Latin",
        cefrLevel: "C1",
        correctionMode: "end-of-session",
      },
    });
    assert.equal(createEnglishSessionRes.statusCode, 201);
    const englishSession = createEnglishSessionRes.json().data;
    assert.equal(englishSession.learningPathId, englishPath.id);
    assert.equal(englishSession.targetLanguage, "English");
    assert.equal(englishSession.supportLanguage, "Spanish");
    assert.equal(englishSession.cefrLevel, "B1");
    assert.equal(englishSession.correctionMode, "after-every-reply");

    const createPortugueseSessionRes = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId: learner.id,
        learningPathId: portuguesePath.id,
        topic: "Ordering at a cafe",
      },
    });
    assert.equal(createPortugueseSessionRes.statusCode, 201);
    const portugueseSession = createPortugueseSessionRes.json().data;
    assert.equal(portugueseSession.learningPathId, portuguesePath.id);
    assert.equal(portugueseSession.targetLanguage, "Portuguese");
    assert.equal(portugueseSession.cefrLevel, "A1");

    // Updating English path afterward does NOT alter historical English session snapshot
    await app.inject({
      method: "PATCH",
      url: `/api/learners/${learner.id}/paths/${englishPath.id}`,
      payload: { cefrLevel: "B2" },
    });
    const reReadEnglishSession = await app.inject({
      method: "GET",
      url: `/api/sessions/${englishSession.id}`,
    });
    assert.equal(reReadEnglishSession.statusCode, 200);
    assert.equal(reReadEnglishSession.json().data.cefrLevel, "B1");

    // 10. Filtering sessions by learningPathId separates English and Portuguese histories
    const englishOnlyRes = await app.inject({
      method: "GET",
      url: `/api/sessions?learnerId=${learner.id}&learningPathId=${englishPath.id}`,
    });
    assert.equal(englishOnlyRes.statusCode, 200);
    assert.equal(englishOnlyRes.json().data.length, 1);
    assert.equal(englishOnlyRes.json().data[0].id, englishSession.id);

    const portugueseOnlyRes = await app.inject({
      method: "GET",
      url: `/api/sessions?learningPathId=${portuguesePath.id}`,
    });
    assert.equal(portugueseOnlyRes.statusCode, 200);
    assert.equal(portugueseOnlyRes.json().data.length, 1);
    assert.equal(portugueseOnlyRes.json().data[0].id, portugueseSession.id);

    // 11. Update & delete session, then delete learner -> 204 and GET -> 404
    const patchSessionRes = await app.inject({
      method: "PATCH",
      url: `/api/sessions/${englishSession.id}`,
      payload: {
        status: "completed",
        summaryNotes: "Reviewed polite interview responses.",
      },
    });
    assert.equal(patchSessionRes.statusCode, 200);
    assert.equal(patchSessionRes.json().data.status, "completed");

    const deleteSessionRes = await app.inject({
      method: "DELETE",
      url: `/api/sessions/${englishSession.id}`,
    });
    assert.equal(deleteSessionRes.statusCode, 204);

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
