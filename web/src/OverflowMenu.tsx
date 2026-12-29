import { useEffect, useRef, useState } from "react";
import type { WaitingAgent } from "./scene/layout.ts";
import { STATE_COLOR } from "./types";

/** Lists the agents without a desk, so that they can still be opened in the Inspector. */
export function OverflowMenu({
  agents,
  selectedSessionId,
  onSelect,
}: {
  agents: WaitingAgent[];
  selectedSessionId: string | null;
  onSelect: (sessionId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setOpen(false);
    };
    // Capture, because the 3D controls may stop the event.
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, [open]);

  if (agents.length === 0) return null;

  return (
    <div className="overflow-menu" ref={menuRef}>
      <button
        type="button"
        className="icon-pill-btn"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title="Agents without a desk"
      >
        +{agents.length} more
      </button>
      {open && (
        <ul className="overflow-list" aria-label="Agents without a desk">
          {agents.map(({ session, shown }) => (
            <li key={session.sessionId}>
              <button
                type="button"
                className={session.sessionId === selectedSessionId ? "active" : ""}
                onClick={() => {
                  onSelect(session.sessionId);
                  setOpen(false);
                }}
              >
                <span className="dot" style={{ background: STATE_COLOR[shown.state] }} />
                <span className="overflow-name">{session.displayName}</span>
                <span className="overflow-path">{session.workspacePath}</span>
                <span className="overflow-state">{shown.state.replace("_", " ")}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
