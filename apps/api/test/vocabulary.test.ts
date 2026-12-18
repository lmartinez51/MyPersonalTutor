import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  LearnerProfileWithPaths,
  PracticeSession,
  VocabularyItem,
} from "@mypersonaltutor/shared";
import { buildApp } from "../src/app.js";

async function createLearnerAndPaths(
  app: ReturnType<typeof buildApp>,
  displayName = "Mateo",
): Promise<{
  learner: LearnerProfileWithPaths;
  englishPathId: string;
  portuguesePathId: string;
}> {
  const res = await app.inject({
    method: "POST",
    url: "/api/learners",
    payload: {
      displayName,
      supportLanguage: "Spanish",
    },
  });
  assert.equal(res.statusCode, 201);
  const learner = res.json().data as LearnerProfileWithPaths;
  const english = learner.learningPaths.find(
    (path) => path.targetLanguage === "English",
  )!;
  const portuguese = learner.learningPaths.find(
    (path) => path.targetLanguage === "Portuguese",
  )!;

  await app.inject({
    method: "PATCH",
    url: `/api/learners/${learner.id}/paths/${english.id}`,
    payload: { cefrLevel: "B1" },
  });
  await app.inject({
    method: "PATCH",
    url: `/api/learners/${learner.id}/paths/${portuguese.id}`,
    payload: { cefrLevel: "A2" },
  });

  return {
    learner,
    englishPathId: english.id,
    portuguesePathId: portuguese.id,
  };
}

test("vocabulary CRUD lifecycle, alphabetical ordering, status filters, and literal LIKE search", async () => {
  const app = buildApp({ databasePath: ":memory:", logger: false });

  try {
    const { learner, englishPathId } = await createLearnerAndPaths(app);
    const baseUrl = `/api/learners/${learner.id}/paths/${englishPathId}/vocabulary`;

    const createZ = await app.inject({
      method: "POST",
      url: baseUrl,
      payload: {
        term: "  Zero   in on  ",
        meaning: "  enfocarse en  ",
        partOfSpeech: "verb",
        exampleSentence: "Let's zero in on the main issue.",
        exampleTranslation: "Enfoquémonos en el problema principal.",
        notes: "Common phrasal verb",
        // Client-supplied normalizedTerm must be ignored by server
        normalizedTerm: "ignored-by-server",
      },
    });
    assert.equal(createZ.statusCode, 201);
    const itemZ = createZ.json().data as VocabularyItem;
    assert.equal(itemZ.term, "Zero in on");
    assert.equal(itemZ.normalizedTerm, "zero in on");
    assert.equal(itemZ.meaning, "enfocarse en");
    assert.equal(itemZ.partOfSpeech, "verb");
    assert.equal(itemZ.status, "active");
    assert.equal(itemZ.sourceSessionId, null);

    const createPercent = await app.inject({
      method: "POST",
      url: baseUrl,
      payload: {
        term: "100% sure",
        meaning: "100% seguro_a",
        partOfSpeech: "phrase",
      },
    });
    assert.equal(createPercent.statusCode, 201);
    const itemPercent = createPercent.json().data as VocabularyItem;

    const createApple = await app.inject({
      method: "POST",
      url: baseUrl,
      payload: {
        term: "apple of my eye",
        meaning: "la niña de mis ojos",
      },
    });
    assert.equal(createApple.statusCode, 201);
    const itemApple = createApple.json().data as VocabularyItem;

    // Default list returns active items in deterministic alphabetical order by normalizedTerm
    const listDefault = await app.inject({ method: "GET", url: baseUrl });
    assert.equal(listDefault.statusCode, 200);
    const listed = listDefault.json().data as VocabularyItem[];
    assert.deepEqual(
      listed.map((item) => item.id),
      [itemPercent.id, itemApple.id, itemZ.id],
    );

    // Search matches term or meaning and escapes SQL LIKE wildcards (% and _)
    const searchPercent = await app.inject({
      method: "GET",
      url: `${baseUrl}?q=${encodeURIComponent("100%")}`,
    });
    assert.equal(searchPercent.statusCode, 200);
    assert.deepEqual(
      (searchPercent.json().data as VocabularyItem[]).map((item) => item.id),
      [itemPercent.id],
    );

    const searchUnderscore = await app.inject({
      method: "GET",
      url: `${baseUrl}?q=${encodeURIComponent("seguro_a")}`,
    });
    assert.equal(searchUnderscore.statusCode, 200);
    assert.deepEqual(
      (searchUnderscore.json().data as VocabularyItem[]).map((item) => item.id),
      [itemPercent.id],
    );

    const searchMeaning = await app.inject({
      method: "GET",
      url: `${baseUrl}?q=${encodeURIComponent("OJOS")}`,
    });
    assert.equal(searchMeaning.statusCode, 200);
    assert.deepEqual(
      (searchMeaning.json().data as VocabularyItem[]).map((item) => item.id),
      [itemApple.id],
    );

    // GET single item
    const getSingle = await app.inject({
      method: "GET",
      url: `${baseUrl}/${itemZ.id}`,
    });
    assert.equal(getSingle.statusCode, 200);
    assert.equal((getSingle.json().data as VocabularyItem).term, "Zero in on");

    // Archive item via PATCH
    const archiveRes = await app.inject({
      method: "PATCH",
      url: `${baseUrl}/${itemZ.id}`,
      payload: { status: "archived" },
    });
    assert.equal(archiveRes.statusCode, 200);
    assert.equal((archiveRes.json().data as VocabularyItem).status, "archived");

    const listActive = await app.inject({
      method: "GET",
      url: `${baseUrl}?status=active`,
    });
    assert.equal((listActive.json().data as VocabularyItem[]).length, 2);

    const listArchived = await app.inject({
      method: "GET",
      url: `${baseUrl}?status=archived`,
    });
    assert.deepEqual(
      (listArchived.json().data as VocabularyItem[]).map((item) => item.id),
      [itemZ.id],
    );

    const listAll = await app.inject({
      method: "GET",
      url: `${baseUrl}?status=all`,
    });
    assert.equal((listAll.json().data as VocabularyItem[]).length, 3);

    // Restore archived item
    const restoreRes = await app.inject({
      method: "PATCH",
      url: `${baseUrl}/${itemZ.id}`,
      payload: { status: "active", notes: "Updated note" },
    });
    assert.equal(restoreRes.statusCode, 200);
    const restored = restoreRes.json().data as VocabularyItem;
    assert.equal(restored.status, "active");
    assert.equal(restored.notes, "Updated note");

    // Permanent DELETE
    const deleteRes = await app.inject({
      method: "DELETE",
      url: `${baseUrl}/${itemApple.id}`,
    });
    assert.equal(deleteRes.statusCode, 204);

    const getDeleted = await app.inject({
      method: "GET",
      url: `${baseUrl}/${itemApple.id}`,
    });
    assert.equal(getDeleted.statusCode, 404);
  } finally {
    await app.close();
  }
});

test("vocabulary normalization handles Unicode NFC, preserves accents, enforces active/archived duplicate 409s, and isolates paths", async () => {
  const app = buildApp({ databasePath: ":memory:", logger: false });

  try {
    const { learner, englishPathId, portuguesePathId } =
      await createLearnerAndPaths(app);
    const ptUrl = `/api/learners/${learner.id}/paths/${portuguesePathId}/vocabulary`;
    const enUrl = `/api/learners/${learner.id}/paths/${englishPathId}/vocabulary`;

    // Create with composed NFC "café"
    const cafeComposed = await app.inject({
      method: "POST",
      url: ptUrl,
      payload: { term: "Café", meaning: "café (bebida)" },
    });
    assert.equal(cafeComposed.statusCode, 201);
    const createdCafe = cafeComposed.json().data as VocabularyItem;
    assert.equal(createdCafe.term, "Café");
    assert.equal(createdCafe.normalizedTerm, "caf\u00e9");

    // Decomposed NFD "cafe\u0301" with extra spaces and casing collides with active entry -> 409
    const cafeDecomposedDup = await app.inject({
      method: "POST",
      url: ptUrl,
      payload: { term: "  CAFE\u0301  ", meaning: "café" },
    });
    assert.equal(cafeDecomposedDup.statusCode, 409);
    assert.equal(cafeDecomposedDup.json().error.code, "CONFLICT");
    assert.match(cafeDecomposedDup.json().error.message, /already exists/i);

    // Accent distinction is preserved ("avó" !== "avô" and "cafe" !== "café")
    const avoFemale = await app.inject({
      method: "POST",
      url: ptUrl,
      payload: { term: "avó", meaning: "abuela" },
    });
    assert.equal(avoFemale.statusCode, 201);

    const avoMale = await app.inject({
      method: "POST",
      url: ptUrl,
      payload: { term: "avô", meaning: "abuelo" },
    });
    assert.equal(avoMale.statusCode, 201);

    const cafeNoAccent = await app.inject({
      method: "POST",
      url: ptUrl,
      payload: { term: "cafe", meaning: "cafetería sin tilde" },
    });
    assert.equal(cafeNoAccent.statusCode, 201);

    // Same term is allowed in English path (path-scoped uniqueness)
    const englishCafe = await app.inject({
      method: "POST",
      url: enUrl,
      payload: { term: "café", meaning: "cafetería" },
    });
    assert.equal(englishCafe.statusCode, 201);

    // Archive Portuguese "Café", then try re-creating -> 409 mentioning restore
    await app.inject({
      method: "PATCH",
      url: `${ptUrl}/${createdCafe.id}`,
      payload: { status: "archived" },
    });

    const dupArchived = await app.inject({
      method: "POST",
      url: ptUrl,
      payload: { term: "café", meaning: "duplicado" },
    });
    assert.equal(dupArchived.statusCode, 409);
    assert.match(dupArchived.json().error.message, /archived/i);
    assert.match(dupArchived.json().error.message, /restore/i);

    // Renaming an active entry to collide with an archived entry -> 409
    const renameCollision = await app.inject({
      method: "PATCH",
      url: `${ptUrl}/${(cafeNoAccent.json().data as VocabularyItem).id}`,
      payload: { term: "CAFÉ" },
    });
    assert.equal(renameCollision.statusCode, 409);
    assert.match(renameCollision.json().error.message, /archived/i);
  } finally {
    await app.close();
  }
});

test("vocabulary enforces learner/path/item ownership, same-path session provenance, immutable provenance on PATCH, and safe session deletion", async () => {
  const app = buildApp({ databasePath: ":memory:", logger: false });

  try {
    const first = await createLearnerAndPaths(app, "Mateo");
    const second = await createLearnerAndPaths(app, "Lucia");

    // Create a session on Mateo's English path
    const sessionRes = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: {
        learnerId: first.learner.id,
        learningPathId: first.englishPathId,
        topic: "Cafe practice",
        status: "completed",
      },
    });
    assert.equal(sessionRes.statusCode, 201);
    const englishSession = sessionRes.json().data as PracticeSession;

    // Create vocabulary item linked to same-path session -> 201
    const enUrl = `/api/learners/${first.learner.id}/paths/${first.englishPathId}/vocabulary`;
    const ptUrl = `/api/learners/${first.learner.id}/paths/${first.portuguesePathId}/vocabulary`;

    const withProvenance = await app.inject({
      method: "POST",
      url: enUrl,
      payload: {
        term: "on the house",
        meaning: "invitación de la casa",
        sourceSessionId: englishSession.id,
      },
    });
    assert.equal(withProvenance.statusCode, 201);
    const saved = withProvenance.json().data as VocabularyItem;
    assert.equal(saved.sourceSessionId, englishSession.id);

    // Cross-path sourceSessionId is rejected with 400
    const crossPathSession = await app.inject({
      method: "POST",
      url: ptUrl,
      payload: {
        term: "por conta da casa",
        meaning: "invitación de la casa",
        sourceSessionId: englishSession.id,
      },
    });
    assert.equal(crossPathSession.statusCode, 400);

    // Unknown sourceSessionId is rejected with 400
    const unknownSession = await app.inject({
      method: "POST",
      url: enUrl,
      payload: {
        term: "check please",
        meaning: "la cuenta por favor",
        sourceSessionId: "99999999-9999-4999-8999-999999999999",
      },
    });
    assert.equal(unknownSession.statusCode, 400);

    // PATCH cannot alter learningPathId or sourceSessionId
    const patchIgnoredFields = await app.inject({
      method: "PATCH",
      url: `${enUrl}/${saved.id}`,
      payload: {
        meaning: "cortesía de la casa",
        learningPathId: first.portuguesePathId,
        sourceSessionId: null,
      },
    });
    assert.equal(patchIgnoredFields.statusCode, 200);
    const patched = patchIgnoredFields.json().data as VocabularyItem;
    assert.equal(patched.meaning, "cortesía de la casa");
    assert.equal(patched.learningPathId, first.englishPathId);
    assert.equal(patched.sourceSessionId, englishSession.id);

    // Ownership checks: wrong path or wrong learner -> 404
    const wrongPathGet = await app.inject({
      method: "GET",
      url: `${ptUrl}/${saved.id}`,
    });
    assert.equal(wrongPathGet.statusCode, 404);

    const wrongLearnerGet = await app.inject({
      method: "GET",
      url: `/api/learners/${second.learner.id}/paths/${first.englishPathId}/vocabulary`,
    });
    assert.equal(wrongLearnerGet.statusCode, 404);

    const wrongPathDelete = await app.inject({
      method: "DELETE",
      url: `${ptUrl}/${saved.id}`,
    });
    assert.equal(wrongPathDelete.statusCode, 404);

    // Invalid/empty inputs rejected with 400
    const emptyTerm = await app.inject({
      method: "POST",
      url: enUrl,
      payload: { term: "   ", meaning: "test" },
    });
    assert.equal(emptyTerm.statusCode, 400);

    const emptyPatch = await app.inject({
      method: "PATCH",
      url: `${enUrl}/${saved.id}`,
      payload: {},
    });
    assert.equal(emptyPatch.statusCode, 400);

    // Deleting the practice session atomically detaches source_session_id = NULL and preserves the vocabulary item
    const deleteSessionRes = await app.inject({
      method: "DELETE",
      url: `/api/sessions/${englishSession.id}`,
    });
    assert.equal(deleteSessionRes.statusCode, 204);

    // Deleting nonexistent session returns 404
    const deleteSessionAgain = await app.inject({
      method: "DELETE",
      url: `/api/sessions/${englishSession.id}`,
    });
    assert.equal(deleteSessionAgain.statusCode, 404);

    const afterSessionDelete = await app.inject({
      method: "GET",
      url: `${enUrl}/${saved.id}`,
    });
    assert.equal(afterSessionDelete.statusCode, 200);
    const detached = afterSessionDelete.json().data as VocabularyItem;
    assert.equal(detached.sourceSessionId, null);
    assert.equal(detached.term, "on the house");
    assert.ok(detached.updatedAt >= patched.updatedAt);

    // Deleting the learner profile cascades cleanly to paths, sessions, and vocabulary
    const deleteLearnerRes = await app.inject({
      method: "DELETE",
      url: `/api/learners/${first.learner.id}`,
    });
    assert.equal(deleteLearnerRes.statusCode, 204);

    const afterLearnerDelete = await app.inject({
      method: "GET",
      url: enUrl,
    });
    assert.equal(afterLearnerDelete.statusCode, 404);
  } finally {
    await app.close();
  }
});
