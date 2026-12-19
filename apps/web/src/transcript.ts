import type { RealtimeItem } from "@openai/agents/realtime";

export type TranscriptRole = "user" | "assistant";

export interface TranscriptMessage {
  id: string;
  role: TranscriptRole;
  text: string;
  status?: "in_progress" | "completed" | "incomplete" | undefined;
}

export interface ExtractedTranscripts {
  userMessages: TranscriptMessage[];
  tutorMessages: TranscriptMessage[];
  orderedMessages: TranscriptMessage[];
}

export interface ScrollMetrics {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}

export interface ScrollState {
  isFollowingBottom: boolean;
  hasUnreadBelow: boolean;
}

export const DEFAULT_COLLAPSE_LINE_LIMIT = 8;
export const DEFAULT_BOTTOM_THRESHOLD_PX = 24;

function normalizeForDedupe(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function collectDistinctParts(parts: Array<string | null | undefined>): string {
  const unique: string[] = [];
  const seen = new Set<string>();

  for (const raw of parts) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = normalizeForDedupe(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(trimmed);
  }

  return unique.join("\n");
}

function extractMessageText(item: Extract<RealtimeItem, { type: "message" }>): string {
  if (item.role === "user") {
    const rawParts: Array<string | null | undefined> = [];
    for (const part of item.content) {
      if (part.type === "input_audio") {
        rawParts.push(part.transcript);
      } else if (part.type === "input_text") {
        rawParts.push(part.text);
      }
    }
    return collectDistinctParts(rawParts);
  }

  if (item.role === "assistant") {
    const rawParts: Array<string | null | undefined> = [];
    for (const part of item.content) {
      if (part.type === "output_audio") {
        rawParts.push(part.transcript);
      } else if (part.type === "output_text") {
        rawParts.push(part.text);
      }
    }
    return collectDistinctParts(rawParts);
  }

  return "";
}

/**
 * Map the full Realtime SDK session history into ordered, deduplicated user and
 * tutor messages while retaining every turn and preserving stable item IDs.
 */
export function extractTranscriptMessages(
  history: readonly RealtimeItem[],
): ExtractedTranscripts {
  const userMessages: TranscriptMessage[] = [];
  const tutorMessages: TranscriptMessage[] = [];
  const orderedMessages: TranscriptMessage[] = [];
  const userIndexById = new Map<string, number>();
  const tutorIndexById = new Map<string, number>();
  const orderedIndexById = new Map<string, number>();

  let userFallbackSeq = 0;
  let tutorFallbackSeq = 0;

  for (const item of history) {
    if (!item || item.type !== "message") continue;
    if (item.role !== "user" && item.role !== "assistant") continue;

    const text = extractMessageText(item);
    if (!text) continue;

    const rawId =
      typeof item.itemId === "string" && item.itemId.trim().length > 0
        ? item.itemId.trim()
        : null;

    if (item.role === "user") {
      const id = rawId ?? `user-fallback-${userFallbackSeq++}`;
      const message: TranscriptMessage = {
        id,
        role: "user",
        text,
        status: item.status,
      };
      const existingIdx = userIndexById.get(id);
      if (existingIdx !== undefined) {
        userMessages[existingIdx] = message;
      } else {
        userIndexById.set(id, userMessages.length);
        userMessages.push(message);
      }
      const existingOrderedIdx = orderedIndexById.get(`user:${id}`);
      if (existingOrderedIdx !== undefined) {
        orderedMessages[existingOrderedIdx] = message;
      } else {
        orderedIndexById.set(`user:${id}`, orderedMessages.length);
        orderedMessages.push(message);
      }
    } else {
      const id = rawId ?? `assistant-fallback-${tutorFallbackSeq++}`;
      const message: TranscriptMessage = {
        id,
        role: "assistant",
        text,
        status: item.status,
      };
      const existingIdx = tutorIndexById.get(id);
      if (existingIdx !== undefined) {
        tutorMessages[existingIdx] = message;
      } else {
        tutorIndexById.set(id, tutorMessages.length);
        tutorMessages.push(message);
      }
      const existingOrderedIdx = orderedIndexById.get(`assistant:${id}`);
      if (existingOrderedIdx !== undefined) {
        orderedMessages[existingOrderedIdx] = message;
      } else {
        orderedIndexById.set(`assistant:${id}`, orderedMessages.length);
        orderedMessages.push(message);
      }
    }
  }

  return { userMessages, tutorMessages, orderedMessages };
}

/**
 * Determine whether a message's text likely exceeds the collapsed line limit
 * based on explicit newlines or approximate wrapped line count.
 */
export function isLongTranscriptMessage(
  text: string,
  lineLimit: number = DEFAULT_COLLAPSE_LINE_LIMIT,
  approxCharsPerLine = 52,
): boolean {
  const paragraphs = text.split(/\r?\n/);
  let estimatedLines = 0;
  for (const paragraph of paragraphs) {
    estimatedLines += Math.max(1, Math.ceil(paragraph.length / approxCharsPerLine));
    if (estimatedLines > lineLimit) {
      return true;
    }
  }
  return false;
}

/** Toggle a single message ID in an expansion set without mutating other IDs. */
export function toggleMessageExpanded(
  expandedIds: ReadonlySet<string>,
  messageId: string,
): Set<string> {
  const next = new Set(expandedIds);
  if (next.has(messageId)) {
    next.delete(messageId);
  } else {
    next.add(messageId);
  }
  return next;
}

/**
 * Retain only expansion states for message IDs still present in the active
 * session history while leaving all matching expanded states untouched.
 */
export function pruneExpandedMessageIds(
  expandedIds: ReadonlySet<string>,
  messages: readonly TranscriptMessage[],
): Set<string> {
  const activeIds = new Set(messages.map((message) => message.id));
  const next = new Set<string>();
  for (const id of expandedIds) {
    if (activeIds.has(id)) {
      next.add(id);
    }
  }
  return next;
}

/**
 * Return true when a scroll container is within `thresholdPx` of its bottom edge.
 */
export function isNearBottom(
  metrics: ScrollMetrics,
  thresholdPx: number = DEFAULT_BOTTOM_THRESHOLD_PX,
): boolean {
  const distanceFromBottom =
    metrics.scrollHeight - (metrics.scrollTop + metrics.clientHeight);
  return distanceFromBottom <= thresholdPx;
}

/**
 * Decide whether a transcript panel should auto-scroll or show an unread
 * indicator when new or updated transcript content arrives.
 */
export function resolveScrollUpdate(
  current: ScrollState,
  hasNewOrUpdatedContent: boolean,
): { nextState: ScrollState; shouldScrollToBottom: boolean } {
  if (!hasNewOrUpdatedContent) {
    return { nextState: current, shouldScrollToBottom: false };
  }

  if (current.isFollowingBottom) {
    return {
      nextState: { isFollowingBottom: true, hasUnreadBelow: false },
      shouldScrollToBottom: true,
    };
  }

  return {
    nextState: { isFollowingBottom: false, hasUnreadBelow: true },
    shouldScrollToBottom: false,
  };
}
