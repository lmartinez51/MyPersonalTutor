export interface FocusableElement {
  isConnected?: boolean;
  hidden?: boolean | string;
  disabled?: boolean;
  focus(): void;
}

export interface ScrollableElement {
  scrollIntoView?: (options?: ScrollIntoViewOptions) => void;
}

export interface ReducedMotionEnvironment {
  matchMedia?: (query: string) => { matches: boolean };
}

/**
 * Returns true when the user has enabled `prefers-reduced-motion: reduce`.
 */
export function prefersReducedMotion(
  env: ReducedMotionEnvironment | undefined = typeof window !== "undefined"
    ? window
    : undefined,
): boolean {
  try {
    return Boolean(env?.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  } catch {
    return false;
  }
}

/**
 * Scrolls an element into view while strictly honoring `prefers-reduced-motion`.
 */
export function scrollElementIntoViewSafely(
  element: ScrollableElement | null | undefined,
  block: ScrollLogicalPosition = "nearest",
  env?: ReducedMotionEnvironment,
): void {
  if (!element || typeof element.scrollIntoView !== "function") {
    return;
  }
  element.scrollIntoView({
    behavior: prefersReducedMotion(env) ? "auto" : "smooth",
    block,
  });
}

function canFocusElement(element: FocusableElement | null | undefined): element is FocusableElement {
  if (!element || typeof element.focus !== "function") {
    return false;
  }
  if (element.isConnected === false) {
    return false;
  }
  if (element.hidden === true || element.disabled === true) {
    return false;
  }
  return true;
}

/**
 * Remembers the originating focus target before opening a contextual surface
 * (drawer, inline panel, confirmation dialog) and restores focus safely on
 * close/cancel without stranding focus on detached DOM nodes.
 */
export class FocusReturnManager {
  private returnTarget: FocusableElement | null = null;

  remember(target: FocusableElement | null | undefined): void {
    this.returnTarget = target ?? null;
  }

  clear(): void {
    this.returnTarget = null;
  }

  restore(fallback?: FocusableElement | null): boolean {
    const primary = this.returnTarget;
    this.returnTarget = null;

    if (canFocusElement(primary)) {
      primary.focus();
      return true;
    }
    if (canFocusElement(fallback)) {
      fallback.focus();
      return true;
    }
    return false;
  }
}

export interface LiveRegionElement {
  textContent: string | null;
}

/**
 * Restrained polite screen-reader announcer that deduplicates identical
 * consecutive announcements and never floods the user with transcript updates.
 */
export class LiveStatusAnnouncer {
  private lastMessage = "";

  constructor(private readonly regionEl: LiveRegionElement) {}

  announce(message: string | null | undefined): void {
    const trimmed = message?.trim() ?? "";
    if (!trimmed) {
      return;
    }
    if (trimmed === this.lastMessage && this.regionEl.textContent === trimmed) {
      return;
    }
    this.lastMessage = trimmed;
    this.regionEl.textContent = trimmed;
  }

  clear(): void {
    this.lastMessage = "";
    this.regionEl.textContent = "";
  }
}

export interface DomHostContainer<TNode> {
  appendChild(node: TNode): TNode;
  contains?(node: TNode): boolean;
}

export type VocabFormMountTarget = "vocabulary" | "practice_drawer";

/**
 * Mounts the single existing `#vocabForm` into either the Vocabulary library
 * slot or the Practice contextual capture drawer without creating duplicate
 * form controls, IDs, or submission pipelines.
 */
export class VocabularyFormHostController<TNode> {
  private currentTarget: VocabFormMountTarget = "vocabulary";

  constructor(
    private readonly formEl: TNode,
    private readonly hosts: Record<VocabFormMountTarget, DomHostContainer<TNode>>,
  ) {}

  getCurrentTarget(): VocabFormMountTarget {
    return this.currentTarget;
  }

  mountIn(target: VocabFormMountTarget): void {
    const host = this.hosts[target];
    if (this.currentTarget !== target || !host.contains?.(this.formEl)) {
      host.appendChild(this.formEl);
      this.currentTarget = target;
    }
  }
}
