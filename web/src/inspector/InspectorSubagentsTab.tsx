import { taskOf } from "../scene/deskLabelModel";
import { AGENT_ACCENT, STATE_COLOR, type AgentSession } from "../types";
import {
  AGENT_KIND_LABEL,
  STATE_LABEL,
  formatDuration,
  formatRelativeTime,
} from "./inspectorData";

export interface InspectorSubagentsTabProps {
  parent: AgentSession | null;
  childrenSessions: AgentSession[];
  siblings: AgentSession[];
  nowMs: number;
  onSelectSession: (sessionId: string) => void;
}

export function InspectorSubagentsTab({
  parent,
  childrenSessions,
  siblings,
  nowMs,
  onSelectSession,
}: InspectorSubagentsTabProps) {
  return (
    <div className="inspector-stack">
      {parent && (
        <section className="inspector-section">
          <div className="section-heading">Parent Session</div>
          <SessionRelationCard
            session={parent}
            nowMs={nowMs}
            onClick={() => onSelectSession(parent.sessionId)}
          />
        </section>
      )}

      {childrenSessions.length > 0 && (
        <section className="inspector-section">
          <div className="section-heading">
            Child Sub-Agents ({childrenSessions.length})
          </div>
          <div className="relation-list">
            {childrenSessions.map((child) => (
              <SessionRelationCard
                key={child.sessionId}
                session={child}
                nowMs={nowMs}
                onClick={() => onSelectSession(child.sessionId)}
              />
            ))}
          </div>
        </section>
      )}

      {siblings.length > 0 && (
        <section className="inspector-section">
          <div className="section-heading">
            Sibling Sub-Agents ({siblings.length})
          </div>
          <div className="relation-list">
            {siblings.map((sibling) => (
              <SessionRelationCard
                key={sibling.sessionId}
                session={sibling}
                nowMs={nowMs}
                onClick={() => onSelectSession(sibling.sessionId)}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function SessionRelationCard({
  session,
  nowMs,
  onClick,
}: {
  session: AgentSession;
  nowMs: number;
  onClick: () => void;
}) {
  const color = STATE_COLOR[session.state];
  const accent = AGENT_ACCENT[session.agentKind];
  const startedMs = Date.parse(session.startedAt);
  const elapsed = Number.isNaN(startedMs)
    ? "—"
    : formatDuration(nowMs - startedMs);
  const lastActive = formatRelativeTime(session.lastEventAt, nowMs);

  return (
    <button type="button" className="relation-card" onClick={onClick}>
      <div className="relation-card-head">
        <span className="relation-card-name">
          <span className="dot" style={{ background: color }} />
          <span>{taskOf(session) ?? session.displayName}</span>
          <span
            className="relation-kind-tag"
            style={{ color: accent, borderColor: `${accent}44` }}
          >
            {AGENT_KIND_LABEL[session.agentKind]}
          </span>
        </span>
        <span className="relation-card-state" style={{ color }}>
          {STATE_LABEL[session.state]}
        </span>
      </div>

      {(session.activeTool || session.activeTarget) && (
        <div className="relation-card-detail">
          {[session.activeTool, session.activeTarget].filter(Boolean).join(" · ")}
        </div>
      )}

      <div className="relation-card-footer">
        <span>
          Up {elapsed} · Active {lastActive}
        </span>
        <span className="relation-jump">Focus →</span>
      </div>
    </button>
  );
}
