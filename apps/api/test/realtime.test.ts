import assert from "node:assert/strict";
import { test } from "node:test";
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

async function createTestLearner(app: ReturnType<typeof buildApp>) {
  const res = await app.inject({
    method: "POST",
    url: "/api/learners",
    payload: {
      displayName: "Sofia",
      targetLanguage: "Spanish",
      supportLanguage: "English",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
    },
  });
  assert.equal(res.statusCode, 201);
  return res.json().data as { id: string };
}

test("POST /api/realtime/client-secret provisions ephemeral secret with mocked OpenAI success", async () => {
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
    const learner = await createTestLearner(app);
    const res = await app.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: { origin: "http://127.0.0.1:5173" },
      payload: {
        learnerId: learner.id,
        scenario: "Ordering at a cafe",
        model: "gpt-realtime-2.1-mini",
      },
    });

    assert.equal(res.statusCode, 201);
    const body = res.json().data;
    assert.equal(body.clientSecret, "ek_mock_ephemeral_secret_123");
    assert.equal(body.expiresAt, 1_900_000_000);
    assert.equal(body.model, "gpt-realtime-2.1-mini");
    assert.equal(body.session.learnerId, learner.id);
    assert.equal(body.session.targetLanguage, "Spanish");
    assert.equal(body.session.transcriptionModel, "gpt-realtime-whisper");
    assert.match(body.session.instructionsVersion, /^\d+\.\d+\.\d+$/);
    assert.ok(typeof body.session.instructions === "string");
    assert.ok(body.session.instructions.includes("Spanish"));
    assert.ok(body.session.instructions.includes("English"));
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
    const learner = await createTestLearner(app);

    // Missing Origin header -> rejected
    const missingOrigin = await app.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      payload: { learnerId: learner.id },
    });
    assert.equal(missingOrigin.statusCode, 403);
    assert.equal(missingOrigin.json().error.code, "FORBIDDEN_ORIGIN");

    // Mismatched hostname even when Host header matches Origin -> rejected (no Host fallback)
    const hostFallbackAttempt = await app.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: {
        host: "evil.example",
        origin: "https://evil.example",
      },
      payload: { learnerId: learner.id },
    });
    assert.equal(hostFallbackAttempt.statusCode, 403);
    assert.equal(hostFallbackAttempt.json().error.code, "FORBIDDEN_ORIGIN");

    // Mismatched scheme (http instead of https) -> rejected
    const schemeMismatch = await app.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: {
        host: "tutor.example.test",
        origin: "http://tutor.example.test",
      },
      payload: { learnerId: learner.id },
    });
    assert.equal(schemeMismatch.statusCode, 403);
    assert.equal(schemeMismatch.json().error.code, "FORBIDDEN_ORIGIN");

    // Non-canonical Origin header with path -> rejected
    const pathOrigin = await app.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: { origin: "https://tutor.example.test/" },
      payload: { learnerId: learner.id },
    });
    assert.equal(pathOrigin.statusCode, 403);
    assert.equal(pathOrigin.json().error.code, "FORBIDDEN_ORIGIN");

    // Exact configured origin -> accepted
    const validOrigin = await app.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: { origin: "https://tutor.example.test" },
      payload: { learnerId: learner.id },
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
    const learner = await createTestLearner(previewApp);

    const acceptedPreview = await previewApp.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: { origin: "https://ais-dev-preview.run.app" },
      payload: { learnerId: learner.id },
    });
    assert.equal(acceptedPreview.statusCode, 201);

    const rejectedHttpPreview = await previewApp.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: { origin: "http://ais-dev-preview.run.app" },
      payload: { learnerId: learner.id },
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
    const learner = await createTestLearner(localApp);

    const acceptedLocal = await localApp.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: { origin: "http://127.0.0.1:3000" },
      payload: { learnerId: learner.id },
    });
    assert.equal(acceptedLocal.statusCode, 201);

    const rejectedViteWithoutConfig = await localApp.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: { origin: "http://127.0.0.1:5173" },
      payload: { learnerId: learner.id },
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
    const learner = await createTestLearner(appNoKey);
    const validHeaders = { origin: "http://127.0.0.1:5173" };

    const badModel = await appNoKey.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: validHeaders,
      payload: { learnerId: learner.id, model: "gpt-4o-arbitrary" },
    });
    assert.equal(badModel.statusCode, 400);
    assert.equal(badModel.json().error.code, "VALIDATION_ERROR");

    const unknownLearner = await appNoKey.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: validHeaders,
      payload: { learnerId: "00000000-0000-4000-8000-000000000000" },
    });
    assert.equal(unknownLearner.statusCode, 404);
    assert.equal(unknownLearner.json().error.code, "NOT_FOUND");

    const missingKey = await appNoKey.inject({
      method: "POST",
      url: "/api/realtime/client-secret",
      headers: validHeaders,
      payload: { learnerId: learner.id },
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
      const learner = await createTestLearner(app);
      const res = await app.inject({
        method: "POST",
        url: "/api/realtime/client-secret",
        headers: { origin: "http://127.0.0.1:5173" },
        payload: { learnerId: learner.id },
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
