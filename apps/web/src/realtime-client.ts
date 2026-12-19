import {
  RealtimeAgent,
  RealtimeSession,
  type RealtimeItem,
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

const LOCKED_VOICE_STATES: ReadonlySet<VoiceConnectionState> = new Set([
  "requesting_credentials",
  "connecting",
  "connected",
  "listening",
  "tutor_speaking",
  "reconnecting",
]);

/**
 * Returns true while a voice session is being requested, connected, active, or
 * reconnecting so learner, learning-path, scenario, and model controls remain
 * locked until the session returns to idle, disconnected, or error.
 */
export function isVoiceContextLocked(state: VoiceConnectionState): boolean {
  return LOCKED_VOICE_STATES.has(state);
}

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
    orderedMessages?: TranscriptMessage[],
  ): void;
  onError(message: string): void;
  onUnexpectedDisconnect(): void;
}

export interface RealtimeAgentInit {
  name: string;
  instructions: string;
}

export interface RealtimeSessionLike {
  transport: {
    on(
      event: "connection_change",
      listener: (status: "connecting" | "connected" | "disconnected") => void,
    ): unknown;
  };
  on(event: "audio_start", listener: () => void): unknown;
  on(event: "audio_stopped", listener: () => void): unknown;
  on(event: "audio_interrupted", listener: () => void): unknown;
  on(
    event: "history_updated",
    listener: (history: RealtimeItem[]) => void,
  ): unknown;
  on(
    event: "error",
    listener: (event: { error: unknown }) => void,
  ): unknown;
  connect(options: { apiKey: string; model: RealtimeModel }): Promise<void>;
  interrupt(): void;
  close(): void;
}

export type RealtimeSessionFactory = (
  agent: RealtimeAgent,
  provisioned: RealtimeClientSecretResponse,
  model: RealtimeModel,
) => RealtimeSessionLike;

export interface VoiceTutorClientOptions {
  createSession?: RealtimeSessionFactory;
}

function defaultCreateRealtimeSession(
  agent: RealtimeAgent,
  provisioned: RealtimeClientSecretResponse,
  model: RealtimeModel,
): RealtimeSessionLike {
  return new RealtimeSession(agent, {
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
  private session: RealtimeSessionLike | null = null;
  private isConnecting = false;
  private manualDisconnect = false;
  private connectAttemptId = 0;
  private readonly createSession: RealtimeSessionFactory;

  constructor(
    private readonly callbacks: VoiceClientCallbacks,
    options?: VoiceTutorClientOptions,
  ) {
    this.createSession = options?.createSession ?? defaultCreateRealtimeSession;
  }

  get hasActiveSession(): boolean {
    return this.session !== null || this.isConnecting;
  }

  async connect(provisioned: RealtimeClientSecretResponse, model: RealtimeModel): Promise<void> {
    if (this.hasActiveSession) {
      return;
    }

    const attemptId = ++this.connectAttemptId;
    this.isConnecting = true;
    this.manualDisconnect = false;
    this.callbacks.onStateChange("connecting");

    let session: RealtimeSessionLike | null = null;
    const isCurrentAttempt = (): boolean =>
      this.connectAttemptId === attemptId &&
      !this.manualDisconnect &&
      (session === null || this.session === session);

    try {
      if (!isCurrentAttempt()) {
        return;
      }

      const agentConfig = buildRealtimeAgentConfig(provisioned);
      const agent = new RealtimeAgent(agentConfig);

      const createdSession = this.createSession(agent, provisioned, model);
      session = createdSession;
      this.session = createdSession;

      createdSession.on("audio_start", () => {
        if (isCurrentAttempt()) {
          this.callbacks.onStateChange("tutor_speaking");
        }
      });

      createdSession.on("audio_stopped", () => {
        if (isCurrentAttempt()) {
          this.callbacks.onStateChange("listening");
        }
      });

      createdSession.on("audio_interrupted", () => {
        if (isCurrentAttempt()) {
          this.callbacks.onStateChange("listening");
        }
      });

      createdSession.on("history_updated", (history) => {
        if (isCurrentAttempt()) {
          const { userMessages, tutorMessages, orderedMessages } =
            extractTranscriptMessages(history);
          this.callbacks.onTranscriptsChange(
            userMessages,
            tutorMessages,
            orderedMessages,
          );
        }
      });

      createdSession.on("error", (event) => {
        if (!isCurrentAttempt()) return;
        const msg =
          event.error instanceof Error
            ? event.error.message
            : "Realtime session encountered an error.";
        this.callbacks.onError(msg);
      });

      createdSession.transport.on("connection_change", (status) => {
        if (!isCurrentAttempt() || this.isConnecting) return;
        if (status === "disconnected") {
          this.session = null;
          this.callbacks.onStateChange("disconnected");
          this.callbacks.onUnexpectedDisconnect();
        }
      });

      await createdSession.connect({
        apiKey: provisioned.clientSecret,
        model,
      });

      if (!isCurrentAttempt()) {
        this.safeCloseSession(createdSession);
        return;
      }

      this.isConnecting = false;
      this.callbacks.onMicStateChange("granted");
      this.callbacks.onStateChange("listening");
    } catch (error) {
      if (!isCurrentAttempt()) {
        return;
      }

      const mapped = mapMediaError(error);
      if (mapped.micState) {
        this.callbacks.onMicStateChange(mapped.micState);
      }
      this.callbacks.onError(mapped.message);
      this.callbacks.onStateChange("error");
      this.cleanupSession(session);
      throw error;
    } finally {
      if (this.connectAttemptId === attemptId) {
        this.isConnecting = false;
      }
    }
  }

  interrupt(): void {
    this.session?.interrupt();
  }

  disconnect(): void {
    this.connectAttemptId += 1;
    this.manualDisconnect = true;
    this.isConnecting = false;
    this.cleanupSession();
    this.callbacks.onStateChange("disconnected");
  }

  private cleanupSession(target?: RealtimeSessionLike | null): void {
    if (target !== undefined) {
      if (this.session === target) {
        this.session = null;
      }
      if (target) {
        this.safeCloseSession(target);
      }
      return;
    }

    const active = this.session;
    this.session = null;
    if (active) {
      this.safeCloseSession(active);
    }
  }

  private safeCloseSession(session: RealtimeSessionLike): void {
    try {
      session.close();
    } catch {
      // Ignore cleanup errors during teardown.
    }
  }
}
