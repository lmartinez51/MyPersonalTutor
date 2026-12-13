import {
  RealtimeAgent,
  RealtimeSession,
} from "@openai/agents/realtime";
import type {
  RealtimeClientSecretResponse,
  RealtimeModel,
} from "@mypersonaltutor/shared";
import {
  extractTranscriptMessages,
  type TranscriptMessage,
} from "./transcript";

export type VoiceConnectionState =
  | "idle"
  | "requesting_credentials"
  | "connecting"
  | "connected"
  | "listening"
  | "tutor_speaking"
  | "reconnecting"
  | "disconnected"
  | "error";

export type MicPermissionState =
  | "unknown"
  | "prompt"
  | "granted"
  | "denied"
  | "unavailable";

export interface VoiceClientCallbacks {
  onStateChange(state: VoiceConnectionState): void;
  onMicStateChange(state: MicPermissionState): void;
  onTranscriptsChange(
    userMessages: TranscriptMessage[],
    tutorMessages: TranscriptMessage[],
  ): void;
  onError(message: string): void;
  onUnexpectedDisconnect(): void;
}

export interface RealtimeAgentInit {
  name: string;
  instructions: string;
}

/**
 * Build the `RealtimeAgent` configuration directly from the server-generated
 * canonical tutor instructions returned by `/api/realtime/client-secret`.
 */
export function buildRealtimeAgentConfig(
  provisioned: RealtimeClientSecretResponse,
): RealtimeAgentInit {
  const instructions = provisioned.session.instructions?.trim();
  if (!instructions) {
    throw new Error(
      "Server response did not include canonical tutor instructions.",
    );
  }
  return {
    name: "MyPersonalTutor",
    instructions,
  };
}

function mapMediaError(error: unknown): {
  micState?: MicPermissionState;
  message: string;
} {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "PermissionDeniedError") {
      return {
        micState: "denied",
        message: "Microphone permission was denied. Allow microphone access and retry.",
      };
    }
    if (error.name === "NotFoundError" || error.name === "DevicesNotFoundError") {
      return {
        micState: "unavailable",
        message: "No microphone was found on this device.",
      };
    }
  }
  return {
    message: error instanceof Error ? error.message : "Failed to connect Realtime voice session.",
  };
}

/** Manages a single browser WebRTC `RealtimeSession` lifecycle and cleanup. */
export class VoiceTutorClient {
  private session: RealtimeSession | null = null;
  private isConnecting = false;
  private manualDisconnect = false;

  constructor(private readonly callbacks: VoiceClientCallbacks) {}

  get hasActiveSession(): boolean {
    return this.session !== null || this.isConnecting;
  }

  async connect(provisioned: RealtimeClientSecretResponse, model: RealtimeModel): Promise<void> {
    if (this.hasActiveSession) {
      return;
    }

    this.isConnecting = true;
    this.manualDisconnect = false;
    this.callbacks.onStateChange("connecting");

    const agentConfig = buildRealtimeAgentConfig(provisioned);
    const agent = new RealtimeAgent(agentConfig);

    const session = new RealtimeSession(agent, {
      transport: "webrtc",
      model,
      config: {
        outputModalities: ["audio"],
        audio: {
          input: {
            transcription: {
              model: provisioned.session.transcriptionModel,
            },
            turnDetection: {
              type: "semantic_vad",
            },
          },
        },
      },
    });

    this.session = session;

    session.on("audio_start", () => {
      if (this.session === session) {
        this.callbacks.onStateChange("tutor_speaking");
      }
    });

    session.on("audio_stopped", () => {
      if (this.session === session) {
        this.callbacks.onStateChange("listening");
      }
    });

    session.on("audio_interrupted", () => {
      if (this.session === session) {
        this.callbacks.onStateChange("listening");
      }
    });

    session.on("history_updated", (history) => {
      if (this.session === session) {
        const { userMessages, tutorMessages } = extractTranscriptMessages(history);
        this.callbacks.onTranscriptsChange(userMessages, tutorMessages);
      }
    });

    session.on("error", (event) => {
      if (this.session !== session) return;
      const msg =
        event.error instanceof Error
          ? event.error.message
          : "Realtime session encountered an error.";
      this.callbacks.onError(msg);
    });

    session.transport.on("connection_change", (status) => {
      if (this.session !== session) return;
      if (status === "disconnected" && !this.manualDisconnect) {
        this.session = null;
        this.callbacks.onStateChange("disconnected");
        this.callbacks.onUnexpectedDisconnect();
      }
    });

    try {
      await session.connect({
        apiKey: provisioned.clientSecret,
        model,
      });
      this.callbacks.onMicStateChange("granted");
      this.callbacks.onStateChange("listening");
    } catch (error) {
      const mapped = mapMediaError(error);
      if (mapped.micState) {
        this.callbacks.onMicStateChange(mapped.micState);
      }
      this.callbacks.onError(mapped.message);
      this.callbacks.onStateChange("error");
      this.cleanupSession();
      throw error;
    } finally {
      this.isConnecting = false;
    }
  }

  interrupt(): void {
    this.session?.interrupt();
  }

  disconnect(): void {
    this.manualDisconnect = true;
    this.cleanupSession();
    this.callbacks.onStateChange("disconnected");
  }

  private cleanupSession(): void {
    const active = this.session;
    this.session = null;
    if (active) {
      try {
        active.close();
      } catch {
        // Ignore cleanup errors during teardown.
      }
    }
  }
}
