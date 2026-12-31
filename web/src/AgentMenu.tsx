import { useEffect, useRef, useState } from "react";
import type { AgentRow } from "./agentRows";
import { STATE_LABEL } from "./inspector/inspectorData";
import { STATE_COLOR } from "./types";

interface AgentMenuProps {
  /** Text of the button that opens the list. */
  label: string;
  /** What the list contains. */
  description: string;
  rows: AgentRow[];
  selectedSessionId: string | null;
  onSelect: (sessionId: string) => void;
}

/** Opens agents without the 3D scene, for the keyboard, screen readers and agents without a desk. */
export function AgentMenu({
  label,
  description,
  rows,
  selectedSessionId,
  onSelect,
}: AgentMenuProps) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setOpen(false);
    };
    // Capture, because the 3D controls may stop the event.
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, [open]);

  const close = () => {
    // The focused row goes away. The Inspector gives the focus back to this button when it closes.
    buttonRef.current?.focus();
    setOpen(false);
  };

  return (
    <div
      className="agent-menu"
      ref={menuRef}
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape") return;
        // Otherwise the loft would also close the Inspector.
        event.stopPropagation();
        close();
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className="icon-pill-btn"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title={description}
      >
        {label}
      </button>
      {open && (
        <ul className="agent-menu-list" aria-label={description}>
          {rows.map((row) => (
            <li key={row.sessionId}>
              <button
                type="button"
                className={row.isSubagent ? "agent-row-sub" : undefined}
                aria-current={row.sessionId === selectedSessionId}
                onClick={() => {
                  close();
                  onSelect(row.sessionId);
                }}
              >
                <span className="dot" style={{ background: STATE_COLOR[row.state] }} />
                <span className="agent-row-name">{row.name}</span>
                <span className="agent-row-detail">{row.detail}</span>
                <span className="agent-row-state">{STATE_LABEL[row.state]}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
