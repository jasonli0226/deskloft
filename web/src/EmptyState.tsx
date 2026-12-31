import { useState } from "react";
import { NewAgentButton } from "./control/NewAgentButton";
import type { HubHealth } from "./hubHealth";
import { SourceList } from "./SourceStatus";

const INSTALL_COMMAND = "deskloft install-hooks --write";
const COPIED_MS = 1800;

/** Shown while no agent is visible. */
export function EmptyState({ health }: { health: HubHealth | null }) {
  const [isCopied, setIsCopied] = useState(false);

  const copy = () => {
    void navigator.clipboard?.writeText(INSTALL_COMMAND).then(() => {
      setIsCopied(true);
      window.setTimeout(() => setIsCopied(false), COPIED_MS);
    });
  };

  return (
    <div className="empty-card">
      <div className="empty-title">Loft is ready — waiting for agents</div>
      <NewAgentButton />
      <div className="empty-desc">
        You can also start a Claude Code session yourself (after installing hooks), or launch the
        hub with <code>--demo</code> to preview simulated workers.
      </div>
      <div className="empty-cmd-row">
        <code className="empty-cmd">{INSTALL_COMMAND}</code>
        <button type="button" className="icon-pill-btn" onClick={copy}>
          {isCopied ? "Copied" : "Copy"}
        </button>
      </div>
      {health && <SourceList health={health} />}
    </div>
  );
}
