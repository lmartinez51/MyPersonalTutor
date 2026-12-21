export interface FocusableAncestor {
  hidden?: boolean | string;
  inert?: boolean;
  parentElement?: FocusableAncestor | null;
  style?: {
    display?: string;
    visibility?: string;
  };
  hasAttribute?: (name: string) => boolean;
}

export interface FocusableElement extends FocusableAncestor {
  isConnected?: boolean;
  disabled?: boolean;
  checkVisibility?: (options?: {
    checkOpacity?: boolean;
    checkVisibilityCSS?: boolean;
  }) => boolean;
  focus(): void;
}

export interface ScrollableElement {
  scrollIntoView?: (options?: ScrollIntoViewOptions) => void;
}

export interface ReducedMotionEnvironment {
  matchMedia?: (query: string) => { matches: boolean };
}

export type ElementVisibilityPredicate = (element: FocusableElement) => boolean;

export interface FocusReturnManagerOptions {
  readonly isElementVisible?: ElementVisibilityPredicate | undefined;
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

function isNodeExplicitlyHiddenOrInert(node: FocusableAncestor): boolean {
  if (Boolean(node.hidden) || node.hasAttribute?.("hidden") === true) {
    return true;
  }
  if (node.inert === true || node.hasAttribute?.("inert") === true) {
    return true;
  }
  const inlineDisplay = node.style?.display?.trim().toLowerCase();
  if (inlineDisplay === "none") {
    return true;
  }
  const inlineVisibility = node.style?.visibility?.trim().toLowerCase();
  if (inlineVisibility === "hidden" || inlineVisibility === "collapse") {
    return true;
  }
  if (
    typeof window !== "undefined" &&
    typeof window.getComputedStyle === "function" &&
    typeof Element !== "undefined" &&
    node instanceof Element
  ) {
    try {
      const computed = window.getComputedStyle(node);
      if (
        computed.display === "none" ||
        computed.visibility === "hidden" ||
        computed.visibility === "collapse"
      ) {
        return true;
      }
    } catch {
      // Ignore non-DOM or detached computed-style errors.
    }
  }
  return false;
}

/**
 * Determines whether an element is genuinely visible and interactive (not
 * detached, not disabled, and not inside a hidden, inert, or display:none
 * ancestor subtree such as an inactive workspace).
 */
export function isElementEffectivelyVisible(
  element: FocusableElement | null | undefined,
  customVisibilityCheck?: ElementVisibilityPredicate,
): element is FocusableElement {
  if (!element || typeof element.focus !== "function") {
    return false;
  }
  if (element.isConnected === false || element.disabled === true) {
    return false;
  }

  let cursor: FocusableAncestor | null | undefined = element;
  const visited = new Set<FocusableAncestor>();
  while (cursor) {
    if (visited.has(cursor)) {
      break;
    }
    visited.add(cursor);
    if (isNodeExplicitlyHiddenOrInert(cursor)) {
      return false;
    }
    cursor = cursor.parentElement;
  }

  if (typeof element.checkVisibility === "function") {
    try {
      if (
        !element.checkVisibility({
          checkOpacity: false,
          checkVisibilityCSS: true,
        })
      ) {
        return false;
      }
    } catch {
      // Ignore unsupported options in partial mocks.
    }
  }

  if (customVisibilityCheck && !customVisibilityCheck(element)) {
    return false;
  }

  return true;
}

/**
 * Remembers the originating focus target before opening a contextual surface
 * (drawer, inline panel, confirmation group) and restores focus safely on
 * close/cancel without stranding focus on detached, disabled, hidden, or
 * inactive-workspace DOM nodes.
 */
export class FocusReturnManager {
  private returnTarget: FocusableElement | null = null;
  private readonly isElementVisible?: ElementVisibilityPredicate | undefined;

  constructor(options?: FocusReturnManagerOptions) {
    this.isElementVisible = options?.isElementVisible;
  }

  remember(target: FocusableElement | null | undefined): void {
    this.returnTarget = target ?? null;
  }

  clear(): void {
    this.returnTarget = null;
  }

  restore(...fallbacks: Array<FocusableElement | null | undefined>): boolean {
    const primary = this.returnTarget;
    this.returnTarget = null;

    if (isElementEffectivelyVisible(primary, this.isElementVisible)) {
      primary.focus();
      return true;
    }
    for (const fallback of fallbacks) {
      if (isElementEffectivelyVisible(fallback, this.isElementVisible)) {
        fallback.focus();
        return true;
      }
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
