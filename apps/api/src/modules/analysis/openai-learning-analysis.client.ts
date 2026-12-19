import {
  buildLearningAnalysisPromptInput,
  LEARNING_ANALYSIS_INSTRUCTIONS,
  LEARNING_ANALYSIS_RESPONSE_SCHEMA,
  learningAnalysisProposalSchema,
} from "./prompts.js";
import {
  LearningAnalysisProviderError,
  type LearningAnalysisInput,
  type LearningAnalysisProposal,
  type LearningAnalysisProvider,
} from "./types.js";

export const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";
export const DEFAULT_LEARNING_ANALYSIS_MODEL = "gpt-6-luna";
export const DEFAULT_LEARNING_ANALYSIS_TIMEOUT_MS = 30_000;

export type FetchLike = typeof fetch;

export interface OpenAILearningAnalysisClientOptions {
  apiKey: string;
  model?: string | undefined;
  fetchFn?: FetchLike | undefined;
  timeoutMs?: number | undefined;
  endpointUrl?: string | undefined;
}

interface ResponsesOutputContentPart {
  type?: unknown;
  text?: unknown;
  refusal?: unknown;
}

interface ResponsesOutputItem {
  type?: unknown;
  content?: unknown;
}

interface ResponsesApiPayload {
  status?: unknown;
  output_text?: unknown;
  output?: unknown;
}

function extractStructuredOutputText(payload: unknown): string {
  if (typeof payload !== "object" || payload === null) {
    throw new LearningAnalysisProviderError(
      "UPSTREAM_INVALID_RESPONSE",
      "OpenAI Responses API returned a non-object payload",
      false,
    );
  }

  const record = payload as ResponsesApiPayload;
  if (record.status === "failed" || record.status === "incomplete") {
    throw new LearningAnalysisProviderError(
      "UPSTREAM_INVALID_RESPONSE",
      `OpenAI Responses API returned non-completed status: ${String(record.status)}`,
      false,
    );
  }

  if (Array.isArray(record.output)) {
    const textChunks: string[] = [];
    for (const item of record.output as ResponsesOutputItem[]) {
      if (item?.type !== "message" || !Array.isArray(item.content)) {
        continue;
      }
      for (const part of item.content as ResponsesOutputContentPart[]) {
        if (part?.type === "refusal") {
          throw new LearningAnalysisProviderError(
            "UPSTREAM_INVALID_RESPONSE",
            "OpenAI learning analysis response contained a refusal",
            false,
          );
        }
        if (part?.type === "output_text" && typeof part.text === "string") {
          textChunks.push(part.text);
        }
      }
    }
    if (textChunks.length > 0) {
      return textChunks.join("");
    }
  }

  if (typeof record.output_text === "string" && record.output_text.trim().length > 0) {
    return record.output_text;
  }

  throw new LearningAnalysisProviderError(
    "UPSTREAM_INVALID_RESPONSE",
    "OpenAI Responses API response did not contain structured output text",
    false,
  );
}

/**
 * Minimal typed OpenAI Responses API client for post-session learning analysis
 * using native `fetch`, strict JSON Schema Structured Outputs, `store: false`,
 * and bounded timeouts.
 */
export class OpenAILearningAnalysisClient implements LearningAnalysisProvider {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly fetchFn: FetchLike;
  private readonly timeoutMs: number;
  private readonly endpointUrl: string;

  constructor(options: OpenAILearningAnalysisClientOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model ?? DEFAULT_LEARNING_ANALYSIS_MODEL;
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_LEARNING_ANALYSIS_TIMEOUT_MS;
    this.endpointUrl = options.endpointUrl ?? OPENAI_RESPONSES_URL;
  }

  async analyzeSession(
    input: LearningAnalysisInput,
  ): Promise<LearningAnalysisProposal> {
    const requestBody = {
      model: this.model,
      store: false,
      instructions: LEARNING_ANALYSIS_INSTRUCTIONS,
      input: buildLearningAnalysisPromptInput(input),
      text: {
        format: {
          type: "json_schema",
          name: "learning_session_observations",
          strict: true,
          schema: LEARNING_ANALYSIS_RESPONSE_SCHEMA,
        },
      },
    };

    let response: Response;
    try {
      response = await this.fetchFn(this.endpointUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError")
      ) {
        throw new LearningAnalysisProviderError(
          "UPSTREAM_TIMEOUT",
          "Timed out waiting for OpenAI learning analysis response",
          true,
        );
      }
      throw new LearningAnalysisProviderError(
        "UPSTREAM_NETWORK_ERROR",
        "Unable to reach OpenAI learning analysis service",
        true,
      );
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new LearningAnalysisProviderError(
          "UPSTREAM_AUTH_ERROR",
          "OpenAI learning analysis authentication failed",
          false,
          response.status,
        );
      }
      if (response.status === 429) {
        throw new LearningAnalysisProviderError(
          "UPSTREAM_RATE_LIMIT",
          "OpenAI learning analysis rate limit exceeded",
          true,
          429,
        );
      }
      if (response.status >= 500) {
        throw new LearningAnalysisProviderError(
          "UPSTREAM_SERVER_ERROR",
          "OpenAI learning analysis service returned a server error",
          true,
          response.status,
        );
      }
      throw new LearningAnalysisProviderError(
        "UPSTREAM_BAD_REQUEST",
        "OpenAI learning analysis rejected the request",
        false,
        response.status,
      );
    }

    let rawResponseJson: unknown;
    try {
      rawResponseJson = await response.json();
    } catch {
      throw new LearningAnalysisProviderError(
        "UPSTREAM_INVALID_RESPONSE",
        "Received malformed JSON from OpenAI Responses API",
        false,
      );
    }

    const outputText = extractStructuredOutputText(rawResponseJson);

    let parsedOutput: unknown;
    try {
      parsedOutput = JSON.parse(outputText);
    } catch {
      throw new LearningAnalysisProviderError(
        "UPSTREAM_INVALID_RESPONSE",
        "Structured output text from OpenAI Responses API was not valid JSON",
        false,
      );
    }

    const validated = learningAnalysisProposalSchema.safeParse(parsedOutput);
    if (!validated.success) {
      throw new LearningAnalysisProviderError(
        "UPSTREAM_INVALID_RESPONSE",
        "Structured output failed learning observation schema validation",
        false,
      );
    }

    return validated.data;
  }
}
