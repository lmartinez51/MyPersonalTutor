import assert from "node:assert/strict";
import { test } from "node:test";
import { OpenAILearningAnalysisClient } from "../src/modules/analysis/openai-learning-analysis.client.js";
import {
  LEARNING_ANALYSIS_RESPONSE_SCHEMA,
  buildLearningAnalysisPromptInput,
} from "../src/modules/analysis/prompts.js";
import {
  LearningAnalysisProviderError,
  type LearningAnalysisInput,
} from "../src/modules/analysis/types.js";

const EXISTING_OBS_ID = "11111111-1111-4111-8111-111111111111";

function makeInput(): LearningAnalysisInput {
  return {
    sessionTopic: "Ordering coffee at a cafe",
    targetLanguage: "English",
    supportLanguage: "Spanish",
    cefrLevel: "B1",
    correctionMode: "important-mistakes-only",
    transcript: [
      { role: "assistant", text: "Welcome! What can I get for you today?" },
      { role: "user", text: "I want one coffee and she want tea." },
      {
        role: "assistant",
        text: "Great—remember 'she wants tea'. Anything else?",
      },
    ],
    existingObservations: [
      {
        id: EXISTING_OBS_ID,
        kind: "recurring_error",
        title: "Omitting third-person -s",
        description: "Drops -s in present simple sentences.",
        status: "active",
      },
    ],
  };
}

test("OpenAILearningAnalysisClient sends a Responses API structured-output request with store: false, no tools, and no learner PII", async () => {
  let capturedUrl: string | undefined;
  let capturedInit: RequestInit | undefined;

  const client = new OpenAILearningAnalysisClient({
    apiKey: "sk-test-secret-key",
    model: "gpt-6-luna",
    fetchFn: async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          id: "resp_123",
          status: "completed",
          output: [
            {
              type: "message",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify({
                    newObservations: [
                      {
                        kind: "demonstrated_strength",
                        title: "  Polite cafe ordering  ",
                        description:
                          "  Communicated order clearly in spontaneous turns.  ",
                        evidenceNote: "  Ordered coffee and tea naturally.  ",
                      },
                    ],
                    evidenceForExistingObservations: [
                      {
                        observationId: EXISTING_OBS_ID,
                        evidenceNote:
                          "  Said 'she want tea' instead of 'she wants tea'.  ",
                      },
                    ],
                  }),
                },
              ],
            },
          ],
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    },
  });

  const proposal = await client.analyzeSession(makeInput());

  assert.equal(capturedUrl, "https://api.openai.com/v1/responses");
  assert.equal(capturedInit?.method, "POST");
  const headers = capturedInit?.headers as Record<string, string>;
  assert.equal(headers.Authorization, "Bearer sk-test-secret-key");
  assert.equal(headers["Content-Type"], "application/json");

  const body = JSON.parse(String(capturedInit?.body)) as Record<
    string,
    unknown
  >;
  assert.equal(body.model, "gpt-6-luna");
  assert.equal(body.store, false);
  assert.equal("tools" in body, false);
  assert.equal(typeof body.instructions, "string");
  assert.deepEqual(body.text, {
    format: {
      type: "json_schema",
      name: "learning_session_observations",
      strict: true,
      schema: LEARNING_ANALYSIS_RESPONSE_SCHEMA,
    },
  });

  // Verify input payload omits personal identifiers such as display names
  const serializedInput = buildLearningAnalysisPromptInput(makeInput());
  assert.equal(serializedInput.includes("displayName"), false);
  assert.equal(serializedInput.includes("learnerId"), false);
  assert.equal(body.input, serializedInput);

  // Verify parsed & trimmed proposal
  assert.deepEqual(proposal, {
    newObservations: [
      {
        kind: "demonstrated_strength",
        title: "Polite cafe ordering",
        description: "Communicated order clearly in spontaneous turns.",
        evidenceNote: "Ordered coffee and tea naturally.",
      },
    ],
    evidenceForExistingObservations: [
      {
        observationId: EXISTING_OBS_ID,
        evidenceNote: "Said 'she want tea' instead of 'she wants tea'.",
      },
    ],
  });
});

test("OpenAILearningAnalysisClient supports custom model override and top-level output_text", async () => {
  let sentModel = "";
  const client = new OpenAILearningAnalysisClient({
    apiKey: "sk-test-secret-key",
    model: "gpt-6-luna-custom",
    fetchFn: async (_input, init) => {
      const parsed = JSON.parse(String(init?.body)) as { model: string };
      sentModel = parsed.model;
      return new Response(
        JSON.stringify({
          output_text: JSON.stringify({
            newObservations: [],
            evidenceForExistingObservations: [],
          }),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  const proposal = await client.analyzeSession(makeInput());
  assert.equal(sentModel, "gpt-6-luna-custom");
  assert.deepEqual(proposal, {
    newObservations: [],
    evidenceForExistingObservations: [],
  });
});

test("OpenAILearningAnalysisClient maps provider failures to retryable and non-retryable LearningAnalysisProviderError codes", async () => {
  // Timeout -> retryable UPSTREAM_TIMEOUT
  const timeoutClient = new OpenAILearningAnalysisClient({
    apiKey: "sk-test",
    model: "gpt-6-luna",
    fetchFn: async () => {
      const err = new Error("Aborted");
      err.name = "TimeoutError";
      throw err;
    },
  });
  await assert.rejects(
    () => timeoutClient.analyzeSession(makeInput()),
    (err: unknown) =>
      err instanceof LearningAnalysisProviderError &&
      err.code === "UPSTREAM_TIMEOUT" &&
      err.retryable === true,
  );

  // Network error -> retryable UPSTREAM_NETWORK_ERROR
  const networkClient = new OpenAILearningAnalysisClient({
    apiKey: "sk-test",
    model: "gpt-6-luna",
    fetchFn: async () => {
      throw new TypeError("fetch failed");
    },
  });
  await assert.rejects(
    () => networkClient.analyzeSession(makeInput()),
    (err: unknown) =>
      err instanceof LearningAnalysisProviderError &&
      err.code === "UPSTREAM_NETWORK_ERROR" &&
      err.retryable === true,
  );

  // HTTP status mapping
  const statusCases: Array<{
    status: number;
    code: string;
    retryable: boolean;
  }> = [
    { status: 401, code: "UPSTREAM_AUTH_ERROR", retryable: false },
    { status: 403, code: "UPSTREAM_AUTH_ERROR", retryable: false },
    { status: 429, code: "UPSTREAM_RATE_LIMIT", retryable: true },
    { status: 500, code: "UPSTREAM_SERVER_ERROR", retryable: true },
    { status: 503, code: "UPSTREAM_SERVER_ERROR", retryable: true },
    { status: 400, code: "UPSTREAM_BAD_REQUEST", retryable: false },
  ];

  for (const tc of statusCases) {
    const client = new OpenAILearningAnalysisClient({
      apiKey: "sk-test",
      model: "gpt-6-luna",
      fetchFn: async () =>
        new Response(
          JSON.stringify({ error: { message: "secret upstream detail" } }),
          { status: tc.status },
        ),
    });
    await assert.rejects(
      () => client.analyzeSession(makeInput()),
      (err: unknown) =>
        err instanceof LearningAnalysisProviderError &&
        err.code === tc.code &&
        err.retryable === tc.retryable &&
        !err.message.includes("secret upstream detail"),
    );
  }
});

test("OpenAILearningAnalysisClient rejects refusals, malformed JSON, and schema violations", async () => {
  const invalidPayloads: unknown[] = [
    // Model refusal
    {
      output: [
        {
          type: "message",
          content: [{ type: "refusal", refusal: "Cannot process." }],
        },
      ],
    },
    // Non-JSON text
    {
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: "not json at all" }],
        },
      ],
    },
    // Exceeds max 3 new observations
    {
      output_text: JSON.stringify({
        newObservations: [1, 2, 3, 4].map((n) => ({
          kind: "recurring_error",
          title: `Obs ${n}`,
          description: "Desc",
          evidenceNote: "Note",
        })),
        evidenceForExistingObservations: [],
      }),
    },
    // Invalid observation UUID
    {
      output_text: JSON.stringify({
        newObservations: [],
        evidenceForExistingObservations: [
          { observationId: "not-a-uuid", evidenceNote: "Note" },
        ],
      }),
    },
    // Unexpected extra field (strict object)
    {
      output_text: JSON.stringify({
        newObservations: [],
        evidenceForExistingObservations: [],
        extraField: true,
      }),
    },
  ];

  for (const payload of invalidPayloads) {
    const client = new OpenAILearningAnalysisClient({
      apiKey: "sk-test",
      model: "gpt-6-luna",
      fetchFn: async () =>
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    await assert.rejects(
      () => client.analyzeSession(makeInput()),
      (err: unknown) =>
        err instanceof LearningAnalysisProviderError &&
        err.code === "UPSTREAM_INVALID_RESPONSE" &&
        err.retryable === false,
    );
  }
});
