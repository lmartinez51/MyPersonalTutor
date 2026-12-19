import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatPracticeSessionStatusLabel,
  PracticeSessionHeartbeatController,
  SESSION_HEARTBEAT_INTERVAL_MS,
} from "../src/session-lifecycle.js";

test("formatPracticeSessionStatusLabel distinguishes completed, interrupted, and historical null endReason rows", () => {
  assert.equal(
    formatPracticeSessionStatusLabel({
      status: "completed",
      endReason: "normal_completion",
    }),
    "Completed",
  );
  assert.equal(
    formatPracticeSessionStatusLabel({
      status: "completed",
      endReason: null,
    }),
    "Completed",
  );
  assert.equal(
    formatPracticeSessionStatusLabel({
      status: "cancelled",
      endReason: "unexpected_disconnect",
    }),
    "Interrupted",
  );
  assert.equal(
    formatPracticeSessionStatusLabel({
      status: "cancelled",
      endReason: "stale_recovery",
    }),
    "Interrupted",
  );
  assert.equal(
    formatPracticeSessionStatusLabel({
      status: "cancelled",
      endReason: null,
    }),
    "Cancelled",
  );
  assert.equal(
    formatPracticeSessionStatusLabel({
      status: "active",
      endReason: null,
    }),
    "Active",
  );
  assert.equal(
    formatPracticeSessionStatusLabel({
      status: "planned",
      endReason: null,
    }),
    "Planned",
  );
});

test("PracticeSessionHeartbeatController sends 30s heartbeats only for active session, prevents stale cross-session ticks, and ignores transient errors", async () => {
  const sent: string[] = [];
  let failNext = false;
  let nextTimerId = 1;
  const callbacks = new Map<number, () => void>();
  const intervals = new Map<number, number>();
  const cleared: number[] = [];

  const controller = new PracticeSessionHeartbeatController<number>({
    sendHeartbeat: async (sessionId) => {
      sent.push(sessionId);
      if (failNext) {
        failNext = false;
        throw new Error("Transient offline failure");
      }
    },
    setIntervalFn: (callback, intervalMs) => {
      const id = nextTimerId++;
      callbacks.set(id, callback);
      intervals.set(id, intervalMs);
      return id;
    },
    clearIntervalFn: (id) => {
      cleared.push(id);
    },
  });

  // Not running until start() is called after POST /api/sessions succeeds
  assert.equal(controller.isRunning, false);
  assert.equal(controller.currentSessionId, null);

  controller.start("session-1");
  assert.equal(controller.isRunning, true);
  assert.equal(controller.currentSessionId, "session-1");
  assert.equal(intervals.get(1), SESSION_HEARTBEAT_INTERVAL_MS);
  assert.equal(SESSION_HEARTBEAT_INTERVAL_MS, 30_000);

  // Regular heartbeat tick sends for session-1
  callbacks.get(1)!();
  await Promise.resolve();
  assert.deepEqual(sent, ["session-1"]);

  // Transient heartbeat failure does NOT stop the heartbeat or clear active session
  failNext = true;
  callbacks.get(1)!();
  await Promise.resolve();
  assert.deepEqual(sent, ["session-1", "session-1"]);
  assert.equal(controller.isRunning, true);
  assert.equal(controller.currentSessionId, "session-1");

  // Starting session-2 clears session-1 timer and guards against stale timer-1 callback
  controller.start("session-2");
  assert.deepEqual(cleared, [1]);
  assert.equal(controller.currentSessionId, "session-2");

  // Stale callback from timer 1 MUST NOT fire a heartbeat for session-1 or affect session-2
  callbacks.get(1)!();
  await Promise.resolve();
  assert.deepEqual(sent, ["session-1", "session-1"]);
  assert.equal(controller.currentSessionId, "session-2");

  // Timer 2 ticks for session-2
  callbacks.get(2)!();
  await Promise.resolve();
  assert.deepEqual(sent, ["session-1", "session-1", "session-2"]);

  // stop() clears timer 2 immediately and suppresses any subsequent callback
  controller.stop();
  assert.deepEqual(cleared, [1, 2]);
  assert.equal(controller.isRunning, false);
  assert.equal(controller.currentSessionId, null);

  callbacks.get(2)!();
  await Promise.resolve();
  assert.deepEqual(sent, ["session-1", "session-1", "session-2"]);
});
