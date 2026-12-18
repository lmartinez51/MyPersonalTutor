import assert from "node:assert/strict";
import { test } from "node:test";
import type { LearningPath } from "@mypersonaltutor/shared";
import { buildApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import {
  OpenAIRealtimeClient,
  type FetchLike,
} from "../src/modules/realtime/openai-realtime.client.js";

function createTestEnv(overrides: Record<string, string | undefined> = {}) {
  return parseEnv({
    NODE_ENV: "test",
    APP_ORIGIN: "http://127.0.0.1:5173",
    OPENAI_API_KEY: "sk-test-secret-key-do-not-leak",
    ...overrides,
  });
}

function createSuccessFetch(): FetchLike {
  return async () =>
    new Response(
      JSON.stringify({
        value: "ek_mock_ephemeral_secret_123",
        expires_at: 1_900_000_000,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
}

async function createConfiguredTestLearner(app: ReturnType<typeof buildApp>) {
  const createRes = await app.inject({
    method: "POST",
    url: "/api/learners",
    payload: {
      displayName: "Mateo",
      supportLanguage: "Spanish",
    },
  });
  assert.equal(createRes.statusCode, 201);
  const learner = createRes.json().data as {
    id: string;
    learningPaths: LearningPath[];
  };
  const englishPath = learner.learningPaths[0]!;
  const portuguesePath = learner.learningPaths[1]!;

  const patchRes = await app.inject({
    method: "PATCH",
    url: `/api/learners/${learner.id}/paths/${englishPath.id}`,
    payload: {
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    },
  });
  assert.equal(patchRes.statusCode, 200);

  return {
    learnerId: learner.id,
    configuredPathId: englishPath.id,
    unconfiguredPathId: portuguesePath.id,
  };
}

test("POST /api/realtime/client-secret provisions ephemeral secret bound to selected learning path", async () => {
  let capturedUrl = "";
  let capturedAuth = "";
  let capturedBody: Record<string, unknown> | undefined;

  const mockFetch: FetchLike = async (url, init) => {
    capturedUrl = String(url);
    const headers = init?.headers as Record<string, string>;
    capturedAuth = headers.Authorization ?? "";
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;

    return new Response(
      JSON.stringify({
        value: "ek_mock_ephemeral_secret_123",
        expires_at: 1_900_000_000,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const env = createTestEnv();
  const app = buildApp({
    env,
    databasePath: ":memory:",
    logger: false,
    realtimeProvider: new OpenAIRealtimeClient({
      apiKey: env.OPENAI_API_KEY!,
      fetchFn: mockFetch,
    }),
  });

  try {
    const { learnerId, configuredPathId } =
      await createConfiguredTestLearner(app);
    const res = await app.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: { origin: "http://127.0.0.1:5173" },
      payload: {
        learnerId,
        learningPathId: configuredPathId,
        scenario: "Ordering at a cafe",
        model: "gpt-realtime-2.1-mini",
      },
    });

    assert.equal(res.statusCode, 201);
    const body = res.json().data;
    assert.equal(body.clientSecret, "ek_mock_ephemeral_secret_123");
    assert.equal(body.expiresAt, 1_900_000_000);
    assert.equal(body.model, "gpt-realtime-2.1-mini");
    assert.equal(body.session.learnerId, learnerId);
    assert.equal(body.session.learningPathId, configuredPathId);
    assert.equal(body.session.targetLanguage, "English");
    assert.equal(body.session.supportLanguage, "Spanish");
    assert.equal(body.session.cefrLevel, "B1");
    assert.equal(body.session.transcriptionModel, "gpt-realtime-whisper");
    assert.match(body.session.instructionsVersion, /^\d+\.\d+\.\d+$/);
    assert.ok(typeof body.session.instructions === "string");
    assert.ok(body.session.instructions.includes("English"));
    assert.ok(body.session.instructions.includes("Spanish"));
    assert.ok(body.session.instructions.includes("Ordering at a cafe"));
    assert.equal(JSON.stringify(body).includes("sk-test-secret-key"), false);

    assert.equal(
      capturedUrl,
      "https://api.openai.com/v1/realtime/client_secrets",
    );
    assert.equal(capturedAuth, "Bearer sk-test-secret-key-do-not-leak");
    assert.deepEqual(capturedBody?.expires_after, {
      anchor: "created_at",
      seconds: 600,
    });
    const upstreamSession = capturedBody?.session as
      | Record<string, unknown>
      | undefined;
    assert.equal(upstreamSession?.instructions, body.session.instructions);
  } finally {
    await app.close();
  }
});

test("POST /api/realtime/client-secret rejects unconfigured CEFR path and cross-learner learningPathId without calling OpenAI", async () => {
  let providerCalled = false;
  const trackingFetch: FetchLike = async () => {
    providerCalled = true;
    return createSuccessFetch()("https://api.openai.com");
  };

  const env = createTestEnv();
  const app = buildApp({
    env,
    databasePath: ":memory:",
    logger: false,
    realtimeProvider: new OpenAIRealtimeClient({
      apiKey: env.OPENAI_API_KEY!,
      fetchFn: trackingFetch,
    }),
  });

  try {
    const first = await createConfiguredTestLearner(app);
    const second = await createConfiguredTestLearner(app);
    const validHeaders = { origin: "http://127.0.0.1:5173" };

    // Unconfigured Portuguese path (cefrLevel === null) -> 400 VALIDATION_ERROR
    const unconfiguredRes = await app.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: validHeaders,
      payload: {
        learnerId: first.learnerId,
        learningPathId: first.unconfiguredPathId,
      },
    });
    assert.equal(unconfiguredRes.statusCode, 400);
    assert.equal(unconfiguredRes.json().error.code, "VALIDATION_ERROR");

    // Cross-learner path ownership mismatch -> 404 NOT_FOUND
    const crossLearnerRes = await app.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: validHeaders,
      payload: {
        learnerId: first.learnerId,
        learningPathId: second.configuredPathId,
      },
    });
    assert.equal(crossLearnerRes.statusCode, 404);
    assert.equal(crossLearnerRes.json().error.code, "NOT_FOUND");

    // Missing learningPathId -> 400 VALIDATION_ERROR
    const missingPathRes = await app.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: validHeaders,
      payload: {
        learnerId: first.learnerId,
      },
    });
    assert.equal(missingPathRes.statusCode, 400);
    assert.equal(missingPathRes.json().error.code, "VALIDATION_ERROR");

    assert.equal(providerCalled, false);
  } finally {
    await app.close();
  }
});

test("POST /api/realtime/client-secret isolates Portuguese path instructions from English path settings for the same learner", async () => {
  let capturedBody: Record<string, unknown> | undefined;

  const mockFetch: FetchLike = async (_url, init) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return createSuccessFetch()("https://api.openai.com/v1/realtime/client_secrets");
  };

  const env = createTestEnv();
  const app = buildApp({
    env,
    databasePath: ":memory:",
    logger: false,
    realtimeProvider: new OpenAIRealtimeClient({
      apiKey: env.OPENAI_API_KEY!,
      fetchFn: mockFetch,
    }),
  });

  try {
    const createRes = await app.inject({
      method: "POST",
      url: "/api/learners",
      payload: {
        displayName: "Mateo",
        supportLanguage: "Spanish",
      },
    });
    assert.equal(createRes.statusCode, 201);
    const learner = createRes.json().data as {
      id: string;
      learningPaths: LearningPath[];
    };
    const englishPath = learner.learningPaths.find(
      (p) => p.targetLanguage === "English",
    )!;
    const portuguesePath = learner.learningPaths.find(
      (p) => p.targetLanguage === "Portuguese",
    )!;

    const patchEnglish = await app.inject({
      method: "PATCH",
      url: `/api/learners/${learner.id}/paths/${englishPath.id}`,
      payload: {
        cefrLevel: "B2",
        correctionMode: "after-every-reply",
      },
    });
    assert.equal(patchEnglish.statusCode, 200);

    const patchPortuguese = await app.inject({
      method: "PATCH",
      url: `/api/learners/${learner.id}/paths/${portuguesePath.id}`,
      payload: {
        cefrLevel: "A1",
        correctionMode: "end-of-session",
      },
    });
    assert.equal(patchPortuguese.statusCode, 200);

    const ptRes = await app.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: { origin: "http://127.0.0.1:5173" },
      payload: {
        learnerId: learner.id,
        learningPathId: portuguesePath.id,
        scenario: "Ordering coffee and pastries at a cafe",
      },
    });

    assert.equal(ptRes.statusCode, 201);
    const body = ptRes.json().data;
    const instructions = body.session.instructions as string;
    const upstreamSession = capturedBody?.session as
      | Record<string, unknown>
      | undefined;

    assert.equal(body.session.learningPathId, portuguesePath.id);
    assert.equal(body.session.targetLanguage, "Portuguese");
    assert.equal(body.session.supportLanguage, "Spanish");
    assert.equal(body.session.cefrLevel, "A1");
    assert.equal(body.session.correctionMode, "end-of-session");

    assert.ok(instructions.includes("Portuguese"));
    assert.ok(instructions.includes("CEFR A1"));
    assert.ok(instructions.includes("end-of-session"));
    assert.ok(instructions.includes("Spanish"));

    assert.equal(instructions.includes("English"), false);
    assert.equal(instructions.includes("CEFR B2"), false);
    assert.equal(/\bB2\b/.test(instructions), false);
    assert.equal(instructions.includes("after-every-reply"), false);

    assert.equal(instructions, upstreamSession?.instructions);
  } finally {
    await app.close();
  }
});

test("POST /api/realtime/client-secret enforces strict origin checks (missing, hostname, scheme, Host fallback)", async () => {
  const env = createTestEnv({
    APP_ORIGIN: "https://tutor.example.test",
  });
  const app = buildApp({
    env,
    databasePath: ":memory:",
    logger: false,
    realtimeProvider: new OpenAIRealtimeClient({
      apiKey: env.OPENAI_API_KEY!,
      fetchFn: createSuccessFetch(),
    }),
  });

  try {
    const { learnerId, configuredPathId } =
      await createConfiguredTestLearner(app);
    const payload = { learnerId, learningPathId: configuredPathId };

    const missingOrigin = await app.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      payload,
    });
    assert.equal(missingOrigin.statusCode, 403);
    assert.equal(missingOrigin.json().error.code, "FORBIDDEN_ORIGIN");

    const hostFallbackAttempt = await app.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: {
        host: "evil.example",
        origin: "https://evil.example",
      },
      payload,
    });
    assert.equal(hostFallbackAttempt.statusCode, 403);
    assert.equal(hostFallbackAttempt.json().error.code, "FORBIDDEN_ORIGIN");

    const schemeMismatch = await app.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: {
        host: "tutor.example.test",
        origin: "http://tutor.example.test",
      },
      payload,
    });
    assert.equal(schemeMismatch.statusCode, 403);
    assert.equal(schemeMismatch.json().error.code, "FORBIDDEN_ORIGIN");

    const pathOrigin = await app.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: { origin: "https://tutor.example.test/" },
      payload,
    });
    assert.equal(pathOrigin.statusCode, 403);
    assert.equal(pathOrigin.json().error.code, "FORBIDDEN_ORIGIN");

    const validOrigin = await app.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: { origin: "https://tutor.example.test" },
      payload,
    });
    assert.equal(validOrigin.statusCode, 201);
  } finally {
    await app.close();
  }
});

test("POST /api/realtime/client-secret supports AI Studio APP_URL fallback and local default origin", async () => {
  const previewEnv = parseEnv({
    NODE_ENV: "test",
    K_SERVICE: "ais-dev-test",
    APP_URL: "https://ais-dev-preview.run.app/",
    OPENAI_API_KEY: "sk-test-secret-key-do-not-leak",
  });
  const previewApp = buildApp({
    env: previewEnv,
    databasePath: ":memory:",
    logger: false,
    realtimeProvider: new OpenAIRealtimeClient({
      apiKey: previewEnv.OPENAI_API_KEY!,
      fetchFn: createSuccessFetch(),
    }),
  });

  try {
    const { learnerId, configuredPathId } =
      await createConfiguredTestLearner(previewApp);
    const payload = { learnerId, learningPathId: configuredPathId };

    const acceptedPreview = await previewApp.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: { origin: "https://ais-dev-preview.run.app" },
      payload,
    });
    assert.equal(acceptedPreview.statusCode, 201);

    const rejectedHttpPreview = await previewApp.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: { origin: "http://ais-dev-preview.run.app" },
      payload,
    });
    assert.equal(rejectedHttpPreview.statusCode, 403);
    assert.equal(rejectedHttpPreview.json().error.code, "FORBIDDEN_ORIGIN");
  } finally {
    await previewApp.close();
  }

  const localEnv = parseEnv({
    NODE_ENV: "test",
    OPENAI_API_KEY: "sk-test-secret-key-do-not-leak",
  });
  const localApp = buildApp({
    env: localEnv,
    databasePath: ":memory:",
    logger: false,
    realtimeProvider: new OpenAIRealtimeClient({
      apiKey: localEnv.OPENAI_API_KEY!,
      fetchFn: createSuccessFetch(),
    }),
  });

  try {
    const { learnerId, configuredPathId } =
      await createConfiguredTestLearner(localApp);
    const payload = { learnerId, learningPathId: configuredPathId };

    const acceptedLocal = await localApp.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: { origin: "http://127.0.0.1:3000" },
      payload,
    });
    assert.equal(acceptedLocal.statusCode, 201);

    const rejectedViteWithoutConfig = await localApp.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: { origin: "http://127.0.0.1:5173" },
      payload,
    });
    assert.equal(rejectedViteWithoutConfig.statusCode, 403);
    assert.equal(
      rejectedViteWithoutConfig.json().error.code,
      "FORBIDDEN_ORIGIN",
    );
  } finally {
    await localApp.close();
  }
});

test("POST /api/realtime/client-secret rejects invalid requests, unknown learners, and missing API key", async () => {
  const appNoKey = buildApp({
    env: createTestEnv({ OPENAI_API_KEY: undefined }),
    databasePath: ":memory:",
    logger: false,
  });

  try {
    const { learnerId, configuredPathId } =
      await createConfiguredTestLearner(appNoKey);
    const validHeaders = { origin: "http://127.0.0.1:5173" };

    const badModel = await appNoKey.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: validHeaders,
      payload: {
        learnerId,
        learningPathId: configuredPathId,
        model: "gpt-4o-arbitrary",
      },
    });
    assert.equal(badModel.statusCode, 400);
    assert.equal(badModel.json().error.code, "VALIDATION_ERROR");

    const unknownLearner = await appNoKey.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: validHeaders,
      payload: {
        learnerId: "00000000-0000-4000-8000-000000000000",
        learningPathId: configuredPathId,
      },
    });
    assert.equal(unknownLearner.statusCode, 404);
    assert.equal(unknownLearner.json().error.code, "NOT_FOUND");

    const missingKey = await appNoKey.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: validHeaders,
      payload: { learnerId, learningPathId: configuredPathId },
    });
    assert.equal(missingKey.statusCode, 503);
    assert.equal(missingKey.json().error.code, "SERVICE_UNAVAILABLE");
  } finally {
    await appNoKey.close();
  }
});

test("POST /api/realtime/client-secret maps OpenAI auth, rate limit, server, timeout, and malformed responses", async () => {
  const scenarios: Array<{
    name: string;
    fetchFn: FetchLike;
    expectedStatus: number;
    expectedCode: string;
  }> = [
    {
      name: "auth error",
      fetchFn: async () => new Response("Unauthorized", { status: 401 }),
      expectedStatus: 502,
      expectedCode: "UPSTREAM_AUTH_ERROR",
    },
    {
      name: "rate limit",
      fetchFn: async () => new Response("Rate limit", { status: 429 }),
      expectedStatus: 429,
      expectedCode: "UPSTREAM_RATE_LIMIT",
    },
    {
      name: "server error",
      fetchFn: async () => new Response("Server error", { status: 500 }),
      expectedStatus: 502,
      expectedCode: "UPSTREAM_ERROR",
    },
    {
      name: "timeout",
      fetchFn: async () => {
        const err = new Error("The operation timed out");
        err.name = "TimeoutError";
        throw err;
      },
      expectedStatus: 504,
      expectedCode: "UPSTREAM_TIMEOUT",
    },
    {
      name: "malformed JSON",
      fetchFn: async () => new Response("not-json", { status: 200 }),
      expectedStatus: 502,
      expectedCode: "UPSTREAM_INVALID_RESPONSE",
    },
    {
      name: "invalid schema",
      fetchFn: async () =>
        new Response(JSON.stringify({ unexpected: true }), { status: 200 }),
      expectedStatus: 502,
      expectedCode: "UPSTREAM_INVALID_RESPONSE",
    },
  ];

  for (const scenario of scenarios) {
    const env = createTestEnv();
    const app = buildApp({
      env,
      databasePath: ":memory:",
      logger: false,
      realtimeProvider: new OpenAIRealtimeClient({
        apiKey: env.OPENAI_API_KEY!,
        fetchFn: scenario.fetchFn,
      }),
    });

    try {
      const { learnerId, configuredPathId } =
        await createConfiguredTestLearner(app);
      const res = await app.inject({
        method: "POST",
        url: "/api/realtime/client-secret",
        headers: { origin: "http://127.0.0.1:5173" },
        payload: { learnerId, learningPathId: configuredPathId },
      });
      assert.equal(res.statusCode, scenario.expectedStatus, scenario.name);
      assert.equal(res.json().error.code, scenario.expectedCode, scenario.name);
      assert.equal(
        JSON.stringify(res.json()).includes("sk-test-secret-key"),
        false,
      );
    } finally {
      await app.close();
    }
  }
});
