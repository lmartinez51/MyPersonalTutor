import {
  DEFAULT_BOTTOM_THRESHOLD_PX,
  isLongTranscriptMessage,
  isNearBottom,
  pruneExpandedMessageIds,
  resolveScrollUpdate,
  toggleMessageExpanded,
  type ScrollState,
  type TranscriptMessage,
} from "./transcript";
import { extractSelectionWithinElement } from "./vocabulary";

export interface TranscriptVocabularyCapture {
  messageId: string;
  messageText: string;
  selectedText: string | null;
}

interface MessageDomRefs {
  article: HTMLElement;
  textEl: HTMLParagraphElement;
  toggleBtn: HTMLButtonElement;
  renderedText: string;
}

export interface TranscriptPanelElements {
  panelLabel: string;
  scrollEl: HTMLElement;
  listEl: HTMLElement;
  emptyEl: HTMLElement;
  jumpBtn: HTMLButtonElement;
  onSaveToVocabulary?: (capture: TranscriptVocabularyCapture) => void;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Manages a single bounded, scrollable transcript panel with stable per-message
 * DOM nodes, per-message 8-line collapse/expand state, and independent
 * intelligent auto-scroll with `Jump to latest`.
 */
export class TranscriptPanelController {
  private readonly nodes = new Map<string, MessageDomRefs>();
  private expandedIds = new Set<string>();
  private scrollState: ScrollState = {
    isFollowingBottom: true,
    hasUnreadBelow: false,
  };
  private resizeObserver: ResizeObserver | null = null;

  constructor(private readonly elements: TranscriptPanelElements) {
    this.elements.scrollEl.addEventListener("scroll", () => {
      this.handleUserScroll();
    });

    this.elements.jumpBtn.addEventListener("click", () => {
      this.jumpToLatest();
    });

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        this.refreshAllOverflowControls();
      });
      this.resizeObserver.observe(this.elements.scrollEl);
    }
  }

  /** Reset transcript panel state cleanly for a new conversation session. */
  reset(placeholderText: string): void {
    for (const refs of this.nodes.values()) {
      refs.article.remove();
    }
    this.nodes.clear();
    this.expandedIds.clear();
    this.scrollState = { isFollowingBottom: true, hasUnreadBelow: false };
    this.elements.jumpBtn.hidden = true;
    this.elements.emptyEl.textContent = placeholderText;
    this.elements.emptyEl.hidden = false;
    this.elements.scrollEl.scrollTop = 0;
  }

  /** Reconcile full session messages in-place without resetting scroll or expansion state. */
  update(messages: readonly TranscriptMessage[], emptyPlaceholder: string): void {
    const preUpdateScrollState: ScrollState = { ...this.scrollState };
    this.expandedIds = pruneExpandedMessageIds(this.expandedIds, messages);

    const activeIds = new Set(messages.map((message) => message.id));
    for (const [id, refs] of this.nodes) {
      if (!activeIds.has(id)) {
        refs.article.remove();
        this.nodes.delete(id);
      }
    }

    if (messages.length === 0) {
      this.elements.emptyEl.textContent = emptyPlaceholder;
      this.elements.emptyEl.hidden = false;
      this.scrollState = { isFollowingBottom: true, hasUnreadBelow: false };
      this.elements.jumpBtn.hidden = true;
      return;
    }

    this.elements.emptyEl.hidden = true;

    let hasNewOrUpdatedContent = false;
    const touchedIds: string[] = [];

    for (let index = 0; index < messages.length; index++) {
      const message = messages[index]!;
      let refs = this.nodes.get(message.id);

      if (!refs) {
        refs = this.createMessageNode(message);
        this.nodes.set(message.id, refs);
        hasNewOrUpdatedContent = true;
        touchedIds.push(message.id);
      } else if (refs.renderedText !== message.text) {
        refs.textEl.textContent = message.text;
        refs.renderedText = message.text;
        hasNewOrUpdatedContent = true;
        touchedIds.push(message.id);
      }

      const expectedSibling = this.elements.listEl.children[index] ?? null;
      if (expectedSibling !== refs.article) {
        this.elements.listEl.insertBefore(refs.article, expectedSibling);
      }
    }

    for (const id of touchedIds) {
      const refs = this.nodes.get(id);
      if (refs) {
        this.syncCollapseControl(id, refs);
      }
    }

    const decision = resolveScrollUpdate(
      preUpdateScrollState,
      hasNewOrUpdatedContent,
    );
    this.scrollState = decision.nextState;

    if (decision.shouldScrollToBottom) {
      this.scrollToBottom("auto");
    }

    this.elements.jumpBtn.hidden = !this.scrollState.hasUnreadBelow;
  }

  /** Jump directly to the newest message and resume auto-follow behavior. */
  jumpToLatest(): void {
    this.scrollState = { isFollowingBottom: true, hasUnreadBelow: false };
    this.elements.jumpBtn.hidden = true;
    this.scrollToBottom(prefersReducedMotion() ? "auto" : "smooth");
  }

  destroy(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private createMessageNode(message: TranscriptMessage): MessageDomRefs {
    const article = document.createElement("article");
    article.className = "transcript-message";
    article.dataset.messageId = message.id;

    const textEl = document.createElement("p");
    textEl.className = "transcript-message-text";
    textEl.textContent = message.text;

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "transcript-toggle-btn";
    toggleBtn.hidden = true;
    toggleBtn.setAttribute("aria-expanded", "false");
    toggleBtn.addEventListener("click", () => {
      this.toggleExpanded(message.id);
    });

    const refs: MessageDomRefs = {
      article,
      textEl,
      toggleBtn,
      renderedText: message.text,
    };

    if (this.elements.onSaveToVocabulary) {
      const onSave = this.elements.onSaveToVocabulary;
      const actionsEl = document.createElement("div");
      actionsEl.className = "transcript-message-actions";

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "transcript-save-btn";
      saveBtn.textContent = "Save to vocabulary";

      let pendingSelection: string | null = null;
      const snapshotSelection = () => {
        pendingSelection = extractSelectionWithinElement(
          window.getSelection(),
          textEl,
        );
      };

      saveBtn.addEventListener("pointerdown", snapshotSelection);
      saveBtn.addEventListener("mousedown", snapshotSelection);
      saveBtn.addEventListener("click", () => {
        const selectedText =
          pendingSelection ??
          extractSelectionWithinElement(window.getSelection(), textEl);
        pendingSelection = null;
        onSave({
          messageId: message.id,
          messageText: refs.renderedText,
          selectedText,
        });
      });

      actionsEl.append(toggleBtn, saveBtn);
      article.append(textEl, actionsEl);
    } else {
      article.append(textEl, toggleBtn);
    }

    return refs;
  }

  private toggleExpanded(messageId: string): void {
    const refs = this.nodes.get(messageId);
    if (!refs) return;
    this.expandedIds = toggleMessageExpanded(this.expandedIds, messageId);
    this.syncCollapseControl(messageId, refs);
  }

  private syncCollapseControl(messageId: string, refs: MessageDomRefs): void {
    const isExpanded = this.expandedIds.has(messageId);

    // Measure overflow against the clamped state so we know if toggling is needed.
    refs.textEl.classList.add("is-clamped");
    const hasLayout = refs.textEl.clientHeight > 0;
    const isLong = hasLayout
      ? refs.textEl.scrollHeight > refs.textEl.clientHeight + 1
      : isLongTranscriptMessage(refs.renderedText);

    if (!isLong && !isExpanded) {
      refs.textEl.classList.remove("is-clamped");
      refs.toggleBtn.hidden = true;
      return;
    }

    if (isExpanded) {
      refs.textEl.classList.remove("is-clamped");
      refs.toggleBtn.hidden = false;
      refs.toggleBtn.textContent = "Show less";
      refs.toggleBtn.setAttribute("aria-expanded", "true");
      refs.toggleBtn.setAttribute(
        "aria-label",
        `Show less of ${this.elements.panelLabel} message`,
      );
    } else {
      refs.textEl.classList.add("is-clamped");
      refs.toggleBtn.hidden = false;
      refs.toggleBtn.textContent = "Show more";
      refs.toggleBtn.setAttribute("aria-expanded", "false");
      refs.toggleBtn.setAttribute(
        "aria-label",
        `Show more of ${this.elements.panelLabel} message`,
      );
    }
  }

  private refreshAllOverflowControls(): void {
    for (const [id, refs] of this.nodes) {
      this.syncCollapseControl(id, refs);
    }
  }

  private handleUserScroll(): void {
    const atBottom = isNearBottom(
      {
        scrollTop: this.elements.scrollEl.scrollTop,
        clientHeight: this.elements.scrollEl.clientHeight,
        scrollHeight: this.elements.scrollEl.scrollHeight,
      },
      DEFAULT_BOTTOM_THRESHOLD_PX,
    );

    if (atBottom) {
      this.scrollState = { isFollowingBottom: true, hasUnreadBelow: false };
      this.elements.jumpBtn.hidden = true;
    } else {
      this.scrollState = {
        ...this.scrollState,
        isFollowingBottom: false,
      };
    }
  }

  private scrollToBottom(behavior: ScrollBehavior): void {
    const targetTop = this.elements.scrollEl.scrollHeight;
    if (typeof this.elements.scrollEl.scrollTo === "function") {
      this.elements.scrollEl.scrollTo({ top: targetTop, behavior });
    } else {
      this.elements.scrollEl.scrollTop = targetTop;
    }
  }
}
