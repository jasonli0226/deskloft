import { useEffect, useRef, useState, type KeyboardEvent } from "react";

/** A button that opens something next to it. A click outside or Escape closes it. */
export function useDisclosure<Root extends HTMLElement>() {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<Root>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    // Capture, because the 3D controls may stop the event.
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, [open]);

  /** Keeps the focus on the page when the focused element goes away. */
  const close = () => {
    buttonRef.current?.focus();
    setOpen(false);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!open || event.key !== "Escape") return;
    // Otherwise the loft would also close the Inspector.
    event.stopPropagation();
    close();
  };

  return { open, toggle: () => setOpen(!open), close, rootRef, buttonRef, onKeyDown };
}
