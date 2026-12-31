import { failedSources, workingSources, type HubHealth } from "./hubHealth";
import { formatRelativeTime } from "./inspector/inspectorData";

/** Top-bar warning, because the agents of a failed source are missing without a trace. */
export function SourceWarning({ health }: { health: HubHealth | null }) {
  const failed = failedSources(health);
  if (failed.length === 0) return null;
  return (
    <span
      className="source-warning"
      role="status"
      title="The hub cannot look for these agents, so they may be missing. Look at its log, or restart it."
    >
      Not watching: {failed.join(", ")}
    </span>
  );
}

/** Tells an empty loft without agents from one whose sources do not work. */
export function SourceList({ health }: { health: HubHealth }) {
  if (health.sources.length === 0) return null;
  const failed = failedSources(health);
  const working = workingSources(health);
  return (
    <div className="empty-sources">
      {failed.length > 0 && (
        <div className="source-warning">
          Not watching: {failed.join(", ")}. Look at the log of the hub, or restart it.
        </div>
      )}
      {working.length > 0 && <div>Watching: {working.join(", ")}</div>}
      <div>
        Last Claude Code hook:{" "}
        {health.lastHookAt
          ? formatRelativeTime(health.lastHookAt, Date.now())
          : "none since the hub started"}
      </div>
    </div>
  );
}
