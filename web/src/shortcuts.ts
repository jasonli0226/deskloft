/**
 * Global keyboard shortcuts for the 3D loft, leaving focused form and interactive controls alone.
 */

const TEXT_ENTRY_TAGS = new Set(["INPUT", "TEXTAREA"]);
const INTERACTIVE_TAGS = new Set(["BUTTON", "SELECT", "SUMMARY"]);
const INTERACTIVE_ROLES = new Set(["button", "tab", "switch", "menuitem"]);
const EDITABLE_VALUES = new Set(["", "true", "plaintext-only"]);

interface ElementLike {
  tagName?: string;
  isContentEditable?: boolean;
  parentElement?: ElementLike | null;
  getAttribute?: (name: string) => string | null;
}

export interface ShortcutEvent {
  target: EventTarget | null;
  code: string;
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  preventDefault: () => void;
}

export interface LoftShortcutActions {
  isDialogOpen: boolean;
  hasUrgent: boolean;
  jumpToNextUrgent: () => void;
  resetCamera: () => void;
  toggleHud: () => void;
  stepSelected: (delta: -1 | 1) => void;
  selectDesk: (index: number) => void;
}

function asElement(target: EventTarget | null): ElementLike | null {
  if (!target || typeof target !== "object") return null;
  const candidate = target as ElementLike;
  return typeof candidate.tagName === "string" ? candidate : null;
}

function isEditableElement(start: ElementLike): boolean {
  if (typeof start.isContentEditable === "boolean") {
    return start.isContentEditable;
  }
  for (let current: ElementLike | null | undefined = start; current; current = current.parentElement) {
    const attr = current.getAttribute?.("contenteditable");
    if (attr === null || attr === undefined) continue;
    const normalized = attr.trim().toLowerCase();
    if (normalized === "false") return false;
    if (EDITABLE_VALUES.has(normalized)) return true;
  }
  return false;
}

/** Whether the event target is a text field or contenteditable region. */
export function isTextEntryTarget(target: EventTarget | null): boolean {
  const el = asElement(target);
  if (!el) return false;
  if (isEditableElement(el)) return true;
  for (let current: ElementLike | null | undefined = el; current; current = current.parentElement) {
    if (current.tagName && TEXT_ENTRY_TAGS.has(current.tagName.toUpperCase())) {
      return true;
    }
  }
  return false;
}

/** Whether the event target is (or sits inside) an interactive control such as a button or link. */
export function isInteractiveControlTarget(target: EventTarget | null): boolean {
  const el = asElement(target);
  if (!el) return false;
  for (let current: ElementLike | null | undefined = el; current; current = current.parentElement) {
    const tag = current.tagName?.toUpperCase();
    if (tag && INTERACTIVE_TAGS.has(tag)) return true;
    if (tag === "A" && current.getAttribute?.("href") !== null && current.getAttribute?.("href") !== undefined) {
      return true;
    }
    const role = current.getAttribute?.("role")?.trim().toLowerCase();
    if (role && INTERACTIVE_ROLES.has(role)) return true;
  }
  return false;
}

/** Handles global loft shortcuts. Escape stays global outside text entry; single-key shortcuts skip controls. */
export function handleLoftShortcut(e: ShortcutEvent, actions: LoftShortcutActions): void {
  // The focus can be on the page itself, so the dialog cannot catch all keys.
  if (actions.isDialogOpen) return;
  if (e.metaKey || e.ctrlKey || isTextEntryTarget(e.target)) {
    return;
  }

  if (e.key === "Escape") {
    actions.resetCamera();
    return;
  }
  if (isInteractiveControlTarget(e.target)) {
    return;
  }

  if (e.code === "Space") {
    if (actions.hasUrgent) {
      e.preventDefault();
      actions.jumpToNextUrgent();
    }
    return;
  }
  if (e.key === "0") {
    actions.resetCamera();
    return;
  }
  if (e.key === "h" || e.key === "H") {
    actions.toggleHud();
    return;
  }
  if (e.key === "[") {
    actions.stepSelected(-1);
    return;
  }
  if (e.key === "]") {
    actions.stepSelected(1);
    return;
  }
  if (e.key >= "1" && e.key <= "9") {
    actions.selectDesk(Number(e.key) - 1);
  }
}
