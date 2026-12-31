import { useEffect, useLayoutEffect, useRef } from "react";
import { useKeyHold } from "../control/keyHold";

/** Moves the focus to the title when the Inspector opens, and back when it closes. */
export function useInspectorFocus() {
  const panelRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const openerRef = useRef<Element | null>(null);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    openerRef.current = document.activeElement;
    return () => {
      const focused = document.activeElement;
      if (!panel?.contains(focused)) return;
      // The keys that the user types into a terminal must not press a button when it goes away.
      if (focused?.closest(".xterm") || useKeyHold.getState().isHeld) return;
      if (openerRef.current instanceof HTMLElement) openerRef.current.focus();
    };
  }, []);

  useEffect(() => {
    // A form in the panel, or the notice that holds the keys, may already have the focus.
    if (panelRef.current?.contains(document.activeElement) || useKeyHold.getState().isHeld) return;
    titleRef.current?.focus();
  }, []);

  return { panelRef, titleRef };
}
