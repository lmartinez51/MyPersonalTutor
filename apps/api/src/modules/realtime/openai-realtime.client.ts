import { z } from "zod";
import { AppError } from "../../plugins/error-handler.js";
import type {
  OpenAIClientSecretRequest,
  OpenAIClientSecretResult,
  RealtimeClientSecretProvider,
} from "./types.js";

const OPENAI_CLIENT_SECRETS_URL =
  "https://api.openai.com/v1/realtime/client_secrets";

const openAIClientSecretResponseSchema = z.object({
  value: z.string().min(1),
  expires_at: z.number().int().positive(),
});

export type FetchLike = typeof fetch;

export interface OpenAIRealtimeClientOptions {
  apiKey: string;
  fetchFn?: FetchLike | undefined;
  timeoutMs?: number | undefined;
  endpointUrl?: string | undefined;
}

/**
 * Minimal typed client for OpenAI's `/v1/realtime/client_secrets` endpoint
 * using native `fetch` with explicit timeout and error mapping.
 */
export class OpenAIRealtimeClient implements RealtimeClientSecretProvider {
  private readonly apiKey: string;
  private readonly fetchFn: FetchLike;
  private readonly timeoutMs: number;
  private readonly endpointUrl: string;

  constructor(options: OpenAIRealtimeClientOptions) {
    this.apiKey = options.apiKey;
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.endpointUrl = options.endpointUrl ?? OPENAI_CLIENT_SECRETS_URL;
  }

  async createClientSecret(
    request: OpenAIClientSecretRequest,
  ): Promise<OpenAIClientSecretResult> {
    let response: Response;
    try {
      response = await this.fetchFn(this.endpointUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError")
      ) {
        throw new AppError(
          504,
          "UPSTREAM_TIMEOUT",
          "Timed out waiting for OpenAI Realtime service",
        );
      }
      throw new AppError(
        502,
        "UPSTREAM_UNAVAILABLE",
        "Unable to reach OpenAI Realtime service",
      );
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new AppError(
          502,
          "UPSTREAM_AUTH_ERROR",
          "OpenAI authentication failed",
        );
      }
      if (response.status === 429) {
        throw new AppError(
          429,
          "UPSTREAM_RATE_LIMIT",
          "OpenAI rate limit exceeded; please try again shortly",
        );
      }
      throw new AppError(
        502,
        "UPSTREAM_ERROR",
        "OpenAI Realtime service returned an error",
      );
    }

    let rawJson: unknown;
    try {
      rawJson = await response.json();
    } catch {
      throw new AppError(
        502,
        "UPSTREAM_INVALID_RESPONSE",
        "Received malformed JSON from OpenAI Realtime service",
      );
    }

    const parsed = openAIClientSecretResponseSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new AppError(
        502,
        "UPSTREAM_INVALID_RESPONSE",
        "Received an invalid client-secret payload from OpenAI Realtime service",
      );
    }

    return {
      value: parsed.data.value,
      expiresAt: parsed.data.expires_at,
    };
  }
}
