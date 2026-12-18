import assert from "node:assert/strict";
import { test } from "node:test";
import type { RealtimeItem } from "@openai/agents/realtime";
import type { RealtimeClientSecretResponse } from "@mypersonaltutor/shared";
import {
  extractTranscriptMessages,
  isLongTranscriptMessage,
  isNearBottom,
  pruneExpandedMessageIds,
  resolveScrollUpdate,
  toggleMessageExpanded,
} from "../src/transcript.ts";
import { buildRealtimeAgentConfig } from "../src/realtime-client.ts";

test("extractTranscriptMessages retains complete session history without truncation", () => {
  const history: RealtimeItem[] = [];
  for (let i = 1; i <= 25; i++) {
    history.push({
      itemId: `user-${i}`,
      type: "message",
      role: "user",
      status: "completed",
      content: [{ type: "input_audio", transcript: `User turn ${i}` }],
    });
    history.push({
      itemId: `tutor-${i}`,
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_audio", transcript: `Tutor reply ${i}` }],
    });
  }

  const { userMessages, tutorMessages } = extractTranscriptMessages(history);
  assert.equal(userMessages.length, 25);
  assert.equal(tutorMessages.length, 25);
  assert.equal(userMessages[0]?.id, "user-1");
  assert.equal(userMessages[24]?.text, "User turn 25");
  assert.equal(tutorMessages[0]?.id, "tutor-1");
  assert.equal(tutorMessages[24]?.text, "Tutor reply 25");
});

test("extractTranscriptMessages preserves stable IDs, deduplicates equivalent content parts, and skips empty/non-message items", () => {
  const history: RealtimeItem[] = [
    {
      itemId: "sys-1",
      type: "message",
      role: "system",
      content: [{ type: "input_text", text: "System prompt" }],
    },
    {
      itemId: "tool-1",
      type: "function_call",
      status: "completed",
      name: "noop",
      arguments: "{}",
      output: null,
    },
    {
      itemId: "u-empty",
      type: "message",
      role: "user",
      status: "in_progress",
      content: [{ type: "input_audio", transcript: null }],
    },
    {
      itemId: "u-1",
      type: "message",
      role: "user",
      status: "completed",
      content: [
        { type: "input_audio", transcript: "Hello tutor" },
        { type: "input_text", text: "Hello   tutor" },
      ],
    },
    {
      itemId: "a-1",
      type: "message",
      role: "assistant",
      status: "in_progress",
      content: [
        { type: "output_audio", transcript: "Welcome! Let's practice." },
        { type: "output_text", text: "Welcome! Let's practice." },
      ],
    },
    // Repeated itemId update (e.g. incremental history snapshot) updates in place rather than duplicating
    {
      itemId: "a-1",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [
        { type: "output_audio", transcript: "Welcome! Let's practice English today." },
      ],
    },
  ];

  const { userMessages, tutorMessages } = extractTranscriptMessages(history);
  assert.deepEqual(userMessages, [
    {
      id: "u-1",
      role: "user",
      text: "Hello tutor",
      status: "completed",
    },
  ]);
  assert.deepEqual(tutorMessages, [
    {
      id: "a-1",
      role: "assistant",
      text: "Welcome! Let's practice English today.",
      status: "completed",
    },
  ]);
});

test("long messages preserve complete text and independent per-message expansion across history updates", () => {
  const longText = Array.from(
    { length: 12 },
    (_, i) => `Line ${i + 1}: Detailed language explanation with examples.`,
  ).join("\n");

  const history: RealtimeItem[] = [
    {
      itemId: "a-long-1",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_audio", transcript: longText }],
    },
    {
      itemId: "a-long-2",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_audio", transcript: `${longText}\nLine 13: extra.` }],
    },
  ];

  const { tutorMessages } = extractTranscriptMessages(history);
  assert.equal(tutorMessages[0]?.text, longText);
  assert.equal(isLongTranscriptMessage(tutorMessages[0]!.text), true);
  assert.equal(isLongTranscriptMessage("Short reply."), false);

  let expanded = new Set<string>();
  expanded = toggleMessageExpanded(expanded, "a-long-1");
  assert.equal(expanded.has("a-long-1"), true);
  assert.equal(expanded.has("a-long-2"), false);

  // Subsequent history update adds a new message; expansion state for a-long-1 persists untouched.
  const nextHistory: RealtimeItem[] = [
    ...history,
    {
      itemId: "a-3",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_audio", transcript: "How would you say that?" }],
    },
  ];
  const updated = extractTranscriptMessages(nextHistory);
  const pruned = pruneExpandedMessageIds(expanded, updated.tutorMessages);
  assert.equal(pruned.has("a-long-1"), true);
  assert.equal(pruned.has("a-long-2"), false);
  assert.equal(pruned.has("a-3"), false);
});

test("intelligent auto-scroll follows at bottom and preserves reading position when scrolled up", () => {
  assert.equal(
    isNearBottom({ scrollTop: 680, clientHeight: 300, scrollHeight: 1000 }, 24),
    true,
  );
  assert.equal(
    isNearBottom({ scrollTop: 500, clientHeight: 300, scrollHeight: 1000 }, 24),
    false,
  );

  const atBottomUpdate = resolveScrollUpdate(
    { isFollowingBottom: true, hasUnreadBelow: false },
    true,
  );
  assert.equal(atBottomUpdate.shouldScrollToBottom, true);
  assert.equal(atBottomUpdate.nextState.hasUnreadBelow, false);

  const scrolledUpUpdate = resolveScrollUpdate(
    { isFollowingBottom: false, hasUnreadBelow: false },
    true,
  );
  assert.equal(scrolledUpUpdate.shouldScrollToBottom, false);
  assert.equal(scrolledUpUpdate.nextState.isFollowingBottom, false);
  assert.equal(scrolledUpUpdate.nextState.hasUnreadBelow, true);
});

test("buildRealtimeAgentConfig passes server-generated canonical instructions verbatim to the browser RealtimeAgent", () => {
  const canonicalInstructions =
    "[Tutor Specification v3.0.0]\nIdentity: MyPersonalTutor...\nTarget: Portuguese, Support: Spanish.";

  const provisioned: RealtimeClientSecretResponse = {
    clientSecret: "ek_mock_123",
    expiresAt: 1_900_000_000,
    model: "gpt-realtime-2.1",
    session: {
      learnerId: "11111111-1111-4111-8111-111111111111",
      learningPathId: "22222222-2222-4222-8222-222222222222",
      targetLanguage: "Portuguese",
      supportLanguage: "Spanish",
      cefrLevel: "A2",
      correctionMode: "important-mistakes-only",
      scenario: "Natural everyday conversation",
      transcriptionModel: "gpt-realtime-whisper",
      instructionsVersion: "3.0.0",
      instructions: canonicalInstructions,
    },
  };

  const agentConfig = buildRealtimeAgentConfig(provisioned);
  assert.equal(agentConfig.name, "MyPersonalTutor");
  assert.equal(agentConfig.instructions, canonicalInstructions);

  assert.throws(() =>
    buildRealtimeAgentConfig({
      ...provisioned,
      session: { ...provisioned.session, instructions: "   " },
    }),
  );
});
