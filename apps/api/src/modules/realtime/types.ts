import type { RealtimeModel } from "@mypersonaltutor/shared";

export interface OpenAIClientSecretRequest {
  expires_after: {
    anchor: "created_at";
    seconds: number;
  };
  session: {
    type: "realtime";
    model: RealtimeModel;
    instructions: string;
    output_modalities: ["audio"];
    audio: {
      input: {
        transcription: {
          model: string;
        };
        turn_detection: {
          type: "semantic_vad";
        };
      };
    };
  };
}

export interface OpenAIClientSecretResult {
  value: string;
  expiresAt: number;
}

export interface RealtimeClientSecretProvider {
  createClientSecret(
    request: OpenAIClientSecretRequest,
  ): Promise<OpenAIClientSecretResult>;
}
