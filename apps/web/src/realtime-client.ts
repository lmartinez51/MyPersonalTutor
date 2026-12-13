import {
  RealtimeAgent,
  RealtimeSession,
  type RealtimeItem,
} from "@openai/agents/realtime";
import type {
  RealtimeClientSecretResponse,
  RealtimeModel,
} from "@mypersonaltutor/shared";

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
  onTranscriptsChange(userLines: string[], tutorLines: string[]): void;
  onError(message: string): void;
  onUnexpectedDisconnect(): void;
}

function extractTranscripts(history: RealtimeItem[]): {
  userLines: string[];
  tutorLines: string[];
} {
  const userLines: string[] = [];
  const tutorLines: string[] = [];

  for (const item of history) {
    if (item.type !== "message") continue;
    if (item.role === "user") {
      for (const part of item.content) {
        if (part.type === "input_audio" && part.transcript) {
          userLines.push(part.transcript);
        } else if (part.type === "input_text" && part.text) {
          userLines.push(part.text);
        }
      }
    } else if (item.role === "assistant") {
      for (const part of item.content) {
        if (part.type === "output_audio" && part.transcript) {
          tutorLines.push(part.transcript);
        } else if (part.type === "output_text" && part.text) {
          tutorLines.push(part.text);
        }
      }
    }
  }

  return { userLines, tutorLines };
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

    const agent = new RealtimeAgent({
      name: "MyPersonalTutor",
      instructions: `Speak primarily in ${provisioned.session.targetLanguage} at CEFR ${provisioned.session.cefrLevel}.`,
    });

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
        const { userLines, tutorLines } = extractTranscripts(history);
        this.callbacks.onTranscriptsChange(userLines, tutorLines);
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
