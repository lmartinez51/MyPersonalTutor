import assert from "node:assert/strict";
import { test } from "node:test";
import type { RealtimeItem } from "@openai/agents/realtime";
import type { RealtimeClientSecretResponse } from "@mypersonaltutor/shared";
import {
  VoiceTutorClient,
  type MicPermissionState,
  type RealtimeSessionLike,
  type VoiceConnectionState,
} from "../src/realtime-client.ts";

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class FakeRealtimeSession implements RealtimeSessionLike {
  readonly connectDeferred = createDeferred<void>();
  closeCalls = 0;
  interruptCalls = 0;

  private readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  private readonly transportListeners = new Map<
    string,
    Array<(status: "connecting" | "connected" | "disconnected") => void>
  >();

  readonly transport = {
    on: (
      event: "connection_change",
      listener: (status: "connecting" | "connected" | "disconnected") => void,
    ) => {
      const list = this.transportListeners.get(event) ?? [];
      list.push(listener);
      this.transportListeners.set(event, list);
      return this.transport;
    },
  };

  on(event: "audio_start", listener: () => void): this;
  on(event: "audio_stopped", listener: () => void): this;
  on(event: "audio_interrupted", listener: () => void): this;
  on(event: "history_updated", listener: (history: RealtimeItem[]) => void): this;
  on(event: "error", listener: (event: { error: unknown }) => void): this;
  on(event: string, listener: (...args: any[]) => void): this {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
    return this;
  }

  connect(): Promise<void> {
    return this.connectDeferred.promise;
  }

  interrupt(): void {
    this.interruptCalls += 1;
  }

  close(): void {
    this.closeCalls += 1;
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener(...args);
    }
  }

  emitTransportConnectionChange(
    status: "connecting" | "connected" | "disconnected",
  ): void {
    for (const listener of this.transportListeners.get("connection_change") ?? []) {
      listener(status);
    }
  }
}

function makeProvisionedResponse(): RealtimeClientSecretResponse {
  return {
    clientSecret: "ek_test_secret",
    expiresAt: 1_900_000_000,
    model: "gpt-realtime-2.1",
    session: {
      learnerId: "11111111-1111-4111-8111-111111111111",
      learningPathId: "22222222-2222-4222-8222-222222222222",
      targetLanguage: "English",
      supportLanguage: "Spanish",
      cefrLevel: "B1",
      correctionMode: "important-mistakes-only",
      scenario: "Natural everyday conversation",
      transcriptionModel: "gpt-realtime-whisper",
      instructionsVersion: "3.0.0",
      instructions: "[Tutor Specification v3.0.0] Test instructions.",
    },
  };
}

function createHarness() {
  const states: VoiceConnectionState[] = [];
  const micStates: MicPermissionState[] = [];
  const errors: string[] = [];
  const transcriptUpdates: Array<{ userCount: number; tutorCount: number }> = [];
  let unexpectedDisconnects = 0;
  const sessions: FakeRealtimeSession[] = [];

  const client = new VoiceTutorClient(
    {
      onStateChange: (state) => states.push(state),
      onMicStateChange: (state) => micStates.push(state),
      onTranscriptsChange: (userMessages, tutorMessages) => {
        transcriptUpdates.push({
          userCount: userMessages.length,
          tutorCount: tutorMessages.length,
        });
      },
      onError: (message) => errors.push(message),
      onUnexpectedDisconnect: () => {
        unexpectedDisconnects += 1;
      },
    },
    {
      createSession: () => {
        const fake = new FakeRealtimeSession();
        sessions.push(fake);
        return fake;
      },
    },
  );

  return {
    client,
    sessions,
    states,
    micStates,
    errors,
    transcriptUpdates,
    get unexpectedDisconnects() {
      return unexpectedDisconnects;
    },
  };
}

test("Test A: manual disconnect while connect is pending suppresses late resolution callbacks and closes the cancelled session", async () => {
  const harness = createHarness();
  const provisioned = makeProvisionedResponse();

  const connectPromise = harness.client.connect(provisioned, "gpt-realtime-2.1");
  assert.equal(harness.sessions.length, 1);
  assert.equal(harness.client.hasActiveSession, true);

  harness.client.disconnect();
  assert.equal(harness.client.hasActiveSession, false);
  assert.deepEqual(harness.states, ["connecting", "disconnected"]);
  assert.equal(harness.sessions[0]!.closeCalls, 1);

  harness.sessions[0]!.connectDeferred.resolve();
  await connectPromise;

  assert.deepEqual(harness.states, ["connecting", "disconnected"]);
  assert.deepEqual(harness.micStates, []);
  assert.deepEqual(harness.errors, []);
  assert.equal(harness.client.hasActiveSession, false);
  assert.ok(harness.sessions[0]!.closeCalls >= 1);

  // Stale events from the cancelled session must not affect client state.
  harness.sessions[0]!.emit("audio_start");
  harness.sessions[0]!.emit("audio_stopped");
  harness.sessions[0]!.emit("audio_interrupted");
  harness.sessions[0]!.emit("history_updated", [
    {
      itemId: "stale-1",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_audio", transcript: "Stale message" }],
    },
  ]);
  harness.sessions[0]!.emit("error", { error: new Error("Stale session error") });
  harness.sessions[0]!.emitTransportConnectionChange("disconnected");

  assert.deepEqual(harness.states, ["connecting", "disconnected"]);
  assert.deepEqual(harness.errors, []);
  assert.deepEqual(harness.transcriptUpdates, []);
  assert.equal(harness.unexpectedDisconnects, 0);
});

test("Test B: manual disconnect while connect is pending suppresses stale rejection errors and preserves disconnected state", async () => {
  const harness = createHarness();
  const provisioned = makeProvisionedResponse();

  const connectPromise = harness.client.connect(provisioned, "gpt-realtime-2.1");
  assert.equal(harness.client.hasActiveSession, true);

  harness.client.disconnect();
  assert.equal(harness.client.hasActiveSession, false);

  harness.sessions[0]!.connectDeferred.reject(
    new Error("Connection closed before setup completed"),
  );
  await connectPromise;

  assert.deepEqual(harness.states, ["connecting", "disconnected"]);
  assert.deepEqual(harness.micStates, []);
  assert.deepEqual(harness.errors, []);
  assert.equal(harness.client.hasActiveSession, false);
  assert.equal(harness.sessions[0]!.closeCalls, 1);
});

test("Test C (stale resolve): immediate reconnection before cancelled attempt 1 resolves keeps attempt 2 intact", async () => {
  const harness = createHarness();
  const provisioned = makeProvisionedResponse();

  const attempt1 = harness.client.connect(provisioned, "gpt-realtime-2.1");
  const session1 = harness.sessions[0]!;
  assert.equal(harness.client.hasActiveSession, true);

  harness.client.disconnect();
  assert.equal(harness.client.hasActiveSession, false);

  // Immediately start attempt 2 while attempt 1 is still pending.
  const attempt2 = harness.client.connect(provisioned, "gpt-realtime-2.1");
  assert.equal(harness.sessions.length, 2);
  const session2 = harness.sessions[1]!;
  assert.equal(harness.client.hasActiveSession, true);

  // Settle cancelled attempt 1 with a delayed resolution.
  session1.connectDeferred.resolve();
  await attempt1;

  // Attempt 1 must not emit listening/granted/error, close session 2, or clear attempt 2's connecting state.
  assert.deepEqual(harness.states, ["connecting", "disconnected", "connecting"]);
  assert.deepEqual(harness.micStates, []);
  assert.deepEqual(harness.errors, []);
  assert.equal(session2.closeCalls, 0);
  assert.equal(harness.client.hasActiveSession, true);

  // Because attempt 2 is still connecting, a duplicate connect call must be ignored and
  // stale events from session 1 must have no effect on attempt 2.
  await harness.client.connect(provisioned, "gpt-realtime-2.1");
  assert.equal(harness.sessions.length, 2);
  session1.emit("audio_start");
  session1.emit("error", { error: new Error("Late error from session 1") });
  session1.emitTransportConnectionChange("disconnected");
  assert.deepEqual(harness.states, ["connecting", "disconnected", "connecting"]);
  assert.deepEqual(harness.errors, []);
  assert.equal(harness.unexpectedDisconnects, 0);

  // Complete attempt 2 normally.
  session2.connectDeferred.resolve();
  await attempt2;

  assert.deepEqual(harness.states, [
    "connecting",
    "disconnected",
    "connecting",
    "listening",
  ]);
  assert.deepEqual(harness.micStates, ["granted"]);
  assert.deepEqual(harness.errors, []);
  assert.equal(harness.client.hasActiveSession, true);
  assert.equal(session2.closeCalls, 0);

  // Final manual disconnect cleans up attempt 2 normally.
  harness.client.disconnect();
  assert.equal(session2.closeCalls, 1);
  assert.equal(harness.client.hasActiveSession, false);
  assert.equal(harness.states.at(-1), "disconnected");
});

test("Test C (stale reject): immediate reconnection before cancelled attempt 1 rejects keeps attempt 2 intact", async () => {
  const harness = createHarness();
  const provisioned = makeProvisionedResponse();

  const attempt1 = harness.client.connect(provisioned, "gpt-realtime-2.1");
  const session1 = harness.sessions[0]!;

  harness.client.disconnect();
  assert.equal(harness.client.hasActiveSession, false);

  const attempt2 = harness.client.connect(provisioned, "gpt-realtime-2.1");
  assert.equal(harness.sessions.length, 2);
  const session2 = harness.sessions[1]!;
  assert.equal(harness.client.hasActiveSession, true);

  // Reject cancelled attempt 1 after attempt 2 is already connecting.
  session1.connectDeferred.reject(
    new Error("Connection closed before session config was acknowledged"),
  );
  await attempt1;

  // Attempt 1 must not emit error, close session 2, or clear attempt 2's isConnecting state.
  assert.deepEqual(harness.states, ["connecting", "disconnected", "connecting"]);
  assert.deepEqual(harness.micStates, []);
  assert.deepEqual(harness.errors, []);
  assert.equal(session2.closeCalls, 0);
  assert.equal(harness.client.hasActiveSession, true);

  // Verify attempt 2 is still in its connecting phase (transport disconnect during connecting does not fire unexpected disconnect).
  session2.emitTransportConnectionChange("disconnected");
  assert.equal(harness.unexpectedDisconnects, 0);
  assert.equal(harness.client.hasActiveSession, true);

  // Resolve attempt 2 normally.
  session2.connectDeferred.resolve();
  await attempt2;

  assert.deepEqual(harness.states, [
    "connecting",
    "disconnected",
    "connecting",
    "listening",
  ]);
  assert.deepEqual(harness.micStates, ["granted"]);
  assert.deepEqual(harness.errors, []);
  assert.equal(harness.client.hasActiveSession, true);
  assert.equal(session2.closeCalls, 0);

  // Final manual disconnect cleans up attempt 2 normally.
  harness.client.disconnect();
  assert.equal(session2.closeCalls, 1);
  assert.equal(harness.client.hasActiveSession, false);
  assert.equal(harness.states.at(-1), "disconnected");
});

test("Test D: genuine current-attempt connection failure reports error, cleans up session, and permits subsequent reconnection", async () => {
  const harness = createHarness();
  const provisioned = makeProvisionedResponse();

  const attempt1 = harness.client.connect(provisioned, "gpt-realtime-2.1");
  const session1 = harness.sessions[0]!;
  assert.equal(harness.client.hasActiveSession, true);

  session1.connectDeferred.reject(new Error("WebRTC handshake failed"));
  await assert.rejects(attempt1, /WebRTC handshake failed/);

  assert.deepEqual(harness.states, ["connecting", "error"]);
  assert.deepEqual(harness.errors, ["WebRTC handshake failed"]);
  assert.equal(session1.closeCalls, 1);
  assert.equal(harness.client.hasActiveSession, false);

  // Subsequent connection attempt succeeds normally.
  const attempt2 = harness.client.connect(provisioned, "gpt-realtime-2.1");
  const session2 = harness.sessions[1]!;
  assert.equal(harness.client.hasActiveSession, true);

  session2.connectDeferred.resolve();
  await attempt2;

  assert.deepEqual(harness.states, [
    "connecting",
    "error",
    "connecting",
    "listening",
  ]);
  assert.deepEqual(harness.micStates, ["granted"]);
  assert.equal(harness.client.hasActiveSession, true);

  harness.client.disconnect();
  assert.equal(session2.closeCalls, 1);
  assert.equal(harness.client.hasActiveSession, false);
});
