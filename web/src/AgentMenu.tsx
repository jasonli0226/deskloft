import type { AgentRow } from "./agentRows";
import { STATE_LABEL } from "./inspector/inspectorData";
import { STATE_COLOR } from "./types";
import { useDisclosure } from "./useDisclosure";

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
  // The Inspector gives the focus back to the button when it closes.
  const { open, toggle, close, rootRef, buttonRef, onKeyDown } = useDisclosure<HTMLDivElement>();

  return (
    <div className="agent-menu" ref={rootRef} onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        className="icon-pill-btn"
        aria-expanded={open}
        onClick={toggle}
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
