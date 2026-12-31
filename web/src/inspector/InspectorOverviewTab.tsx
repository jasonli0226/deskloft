import { useMemo, useState } from "react";
import {
  IDLE_ACTIVITIES,
  IDLE_ACTIVITY_META,
} from "../scene/idleActivity";
import { taskOf } from "../scene/deskLabelModel";
import { useLabStore } from "../store";
import { STATE_COLOR, type AgentSession } from "../types";
import {
  buildResumeCommand,
  exportFilename,
  formatActivityJson,
  formatActivityMarkdown,
  formatCdCommand,
} from "./inspectorActions";
import {
  STATE_LABEL,
  computeStateBreakdown,
  extractRecentTargets,
  formatPid,
  formatRelativeTime,
  shortenSessionId,
} from "./inspectorData";
import { extractTargetCalls, formatStepDuration } from "./inspectorTimeline";
import { downloadTextFile, useCopyFeedback } from "./useCopyFeedback";

export interface InspectorOverviewTabProps {
  session: AgentSession;
  childrenSessions: AgentSession[];
  subagentCount: number;
  errorRate: string;
  nowMs: number;
  onSelectSession: (sessionId: string) => void;
  onOpenSubagents: () => void;
  onOpenErrors: () => void;
}

export function InspectorOverviewTab({
  session,
  childrenSessions,
  subagentCount,
  errorRate,
  nowMs,
  onSelectSession,
  onOpenSubagents,
  onOpenErrors,
}: InspectorOverviewTabProps) {
  const [expandedTarget, setExpandedTarget] = useState<string | null>(null);
  const { copiedKey, copy } = useCopyFeedback();
  const idleOverride = useLabStore(
    (s) => s.idleOverrides[session.sessionId] ?? null
  );
  const setIdleOverride = useLabStore((s) => s.setIdleOverride);

  const breakdown = useMemo(
    () => computeStateBreakdown(session.recentActivity),
    [session.recentActivity]
  );
  const recentTargets = useMemo(
    () => extractRecentTargets(session.recentActivity, 8),
    [session.recentActivity]
  );

  const cdCmd = useMemo(
    () => formatCdCommand(session.workspacePath),
    [session.workspacePath]
  );
  const resumeCmd = useMemo(() => buildResumeCommand(session), [session]);

  const handleDownloadJson = () => {
    downloadTextFile(
      exportFilename(session),
      formatActivityJson(session),
      "application/json;charset=utf-8"
    );
  };

  return (
    <div className="inspector-stack">
      {/* KPI Metrics */}
      <div className="kpi-row">
        <div className="meta-card">
          <div className="meta-label">Tool Calls</div>
          <div className="kpi-value">{session.metrics.toolCalls}</div>
        </div>
        <button
          type="button"
          className="meta-card meta-card-button"
          onClick={onOpenErrors}
          title="Show the errors in the timeline"
        >
          <div className="meta-label">Errors</div>
          <div className="kpi-value">
            <span
              style={{
                color: session.metrics.errors > 0 ? "#f87171" : "#f1f5f9",
              }}
            >
              {session.metrics.errors}
            </span>
            <span className="kpi-sub">{errorRate}</span>
          </div>
        </button>
        <div className="meta-card">
          <div className="meta-label">Sub-Agents</div>
          <div className="kpi-value">{subagentCount}</div>
        </div>
      </div>

      {/* Lounge Idle Activity Picker */}
      {session.state === "idle" && (
        <section className="inspector-section">
          <div className="section-heading">Lounge Activity</div>
          <div className="action-strip" role="group" aria-label="Idle lounge activity">
            <button
              type="button"
              className={`action-chip${idleOverride === null ? " is-active" : ""}`}
              aria-pressed={idleOverride === null}
              onClick={() => setIdleOverride(session.sessionId, null)}
              title="Automatically cycle through lounge activities"
            >
              Auto
            </button>
            {IDLE_ACTIVITIES.map((id) => {
              const meta = IDLE_ACTIVITY_META[id];
              const active = idleOverride === id;
              return (
                <button
                  key={id}
                  type="button"
                  className={`action-chip${active ? " is-active" : ""}`}
                  aria-pressed={active}
                  onClick={() => setIdleOverride(session.sessionId, id)}
                  title={meta.description}
                >
                  {meta.label}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Quick Utility Actions */}
      <section className="inspector-section">
        <div className="section-heading">Quick Actions</div>
        <div className="action-strip">
          {cdCmd && (
            <button
              type="button"
              className="action-chip"
              onClick={() => copy("cd", cdCmd)}
              title={cdCmd}
            >
              {copiedKey === "cd" ? "Copied cd" : "Copy cd"}
            </button>
          )}
          {resumeCmd && (
            <button
              type="button"
              className="action-chip"
              onClick={() => copy("resume", resumeCmd)}
              title={resumeCmd}
            >
              {copiedKey === "resume" ? "Copied resume" : "Copy resume"}
            </button>
          )}
          <button
            type="button"
            className="action-chip"
            onClick={() => copy("sessionId", session.sessionId)}
            title={session.sessionId}
          >
            {copiedKey === "sessionId" ? "Copied ID" : "Copy ID"}
          </button>
          {session.pid != null && (
            <button
              type="button"
              className="action-chip"
              onClick={() => copy("pid", String(session.pid))}
              title={`PID ${session.pid}`}
            >
              {copiedKey === "pid" ? "Copied PID" : "Copy PID"}
            </button>
          )}
          <button
            type="button"
            className="action-chip"
            onClick={() => copy("md", formatActivityMarkdown(session))}
            title="Copy session summary & recent activity as Markdown"
          >
            {copiedKey === "md" ? "Copied MD" : "Copy Markdown"}
          </button>
          <button
            type="button"
            className="action-chip"
            onClick={handleDownloadJson}
            title="Download recent activity log as JSON"
          >
            Export JSON
          </button>
        </div>
      </section>

      {/* Environment & Runtime */}
      <section className="inspector-section">
        <div className="section-heading">Environment &amp; Runtime</div>
        <div className="env-card">
          <div className="env-row env-row-full">
            <span className="meta-label">Workspace</span>
            <code className="env-value-wrap">{session.workspacePath}</code>
          </div>
          <div className="env-grid">
            <div className="env-row">
              <span className="meta-label">Branch</span>
              <span className="env-value-wrap">{session.gitBranch ?? "—"}</span>
            </div>
            <div className="env-row">
              <span className="meta-label">Host</span>
              <span className="env-value-wrap">{session.hostId}</span>
            </div>
            <div className="env-row">
              <span className="meta-label">PID</span>
              <code className="env-value-wrap">{formatPid(session.pid)}</code>
            </div>
            <div className="env-row">
              <span className="meta-label">Session ID</span>
              <code className="env-value-wrap" title={session.sessionId}>
                {shortenSessionId(session.sessionId)}
              </code>
            </div>
            <div className="env-row">
              <span className="meta-label">Control</span>
              <span className="env-value-wrap">{session.controlMode}</span>
            </div>
          </div>
        </div>
      </section>

      {/* Proportional Activity Breakdown */}
      <section className="inspector-section">
        <div className="section-heading">Activity Breakdown</div>
        {breakdown.length > 0 ? (
          <div className="breakdown-card">
            <div
              className="breakdown-bar"
              role="img"
              aria-label="Activity state proportions"
            >
              {breakdown.map((seg) => (
                <div
                  key={seg.state}
                  className="breakdown-seg"
                  style={{
                    flexGrow: seg.count,
                    background: STATE_COLOR[seg.state],
                  }}
                  title={`${STATE_LABEL[seg.state]}: ${seg.count} (${seg.pct}%)`}
                />
              ))}
            </div>
            <div className="breakdown-legend">
              {breakdown.map((seg) => (
                <span key={seg.state} className="breakdown-chip">
                  <span
                    className="dot"
                    style={{ background: STATE_COLOR[seg.state] }}
                  />
                  <span>{STATE_LABEL[seg.state]}</span>
                  <span className="breakdown-pct">{seg.pct}%</span>
                </span>
              ))}
            </div>
          </div>
        ) : (
          <div className="muted-empty">No recent active tool breakdown yet.</div>
        )}
      </section>

      {/* Deduplicated Recent Files & Commands (expandable on click) */}
      <section className="inspector-section">
        <div className="section-heading">Recent Files &amp; Commands</div>
        {recentTargets.length > 0 ? (
          <div className="target-list">
            {recentTargets.map((item) => {
              const isOpen = expandedTarget === item.target;
              const matchingCalls = isOpen
                ? extractTargetCalls(session.recentActivity, item.target)
                : [];
              const copyId = `target:${item.target}`;

              return (
                <div
                  className={`target-card${isOpen ? " is-expanded" : ""}`}
                  key={item.target}
                >
                  <button
                    type="button"
                    className="target-row"
                    aria-expanded={isOpen}
                    onClick={() =>
                      setExpandedTarget((curr) =>
                        curr === item.target ? null : item.target
                      )
                    }
                  >
                    <span
                      className="dot target-dot"
                      style={{ background: STATE_COLOR[item.state] }}
                    />
                    <div className="target-main">
                      <div className="target-text">{item.target}</div>
                      <div className="target-meta">
                        <span>{item.toolName ?? STATE_LABEL[item.state]}</span>
                        <span>·</span>
                        <span>{formatRelativeTime(item.timestamp, nowMs)}</span>
                      </div>
                    </div>
                    {item.count > 1 && (
                      <span className="target-count">×{item.count}</span>
                    )}
                    <span className="row-chevron" aria-hidden="true">
                      {isOpen ? "▾" : "▸"}
                    </span>
                  </button>

                  {isOpen && (
                    <div className="detail-panel">
                      <div className="detail-panel-head">
                        <span className="detail-panel-label">
                          {matchingCalls.length}{" "}
                          {matchingCalls.length === 1 ? "call" : "calls"}
                        </span>
                        <button
                          type="button"
                          className="mini-copy-btn"
                          onClick={() => copy(copyId, item.target)}
                        >
                          {copiedKey === copyId ? "Copied" : "Copy target"}
                        </button>
                      </div>
                      <div className="call-history-list">
                        {matchingCalls.map((call) => {
                          const dur = call.durationMs ?? call.stepDeltaMs;
                          return (
                            <div
                              className="call-history-row"
                              key={`${call.index}-${call.timestamp}`}
                            >
                              <div className="call-history-head">
                                <span
                                  className="timeline-item-tool"
                                  style={{ color: STATE_COLOR[call.state] }}
                                >
                                  <span
                                    className="dot"
                                    style={{ background: STATE_COLOR[call.state] }}
                                  />
                                  {call.toolName ?? STATE_LABEL[call.state]}
                                  <span className="call-state-tag">
                                    {STATE_LABEL[call.state]}
                                  </span>
                                </span>
                                <span className="timeline-item-time">
                                  {dur != null && (
                                    <span className="duration-pill">
                                      {formatStepDuration(dur)}
                                    </span>
                                  )}
                                  {call.exitCode != null && (
                                    <span
                                      className={`exit-pill ${
                                        call.exitCode === 0 ? "exit-ok" : "exit-err"
                                      }`}
                                    >
                                      exit {call.exitCode}
                                    </span>
                                  )}
                                  <span>{formatRelativeTime(call.timestamp, nowMs)}</span>
                                  <span>·</span>
                                  <span>{formatClock(call.timestamp)}</span>
                                </span>
                              </div>
                              {call.description && (
                                <div className="detail-desc">{call.description}</div>
                              )}
                              {call.detail && call.detail !== call.target && (
                                <code className="detail-code">{call.detail}</code>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="muted-empty">No redacted targets recorded yet.</div>
        )}
      </section>

      {/* Quick Sub-Agent Jump */}
      {childrenSessions.length > 0 && (
        <section className="inspector-section">
          <div className="section-heading-row">
            <span className="section-heading">
              Sub-Agents ({childrenSessions.length})
            </span>
            <button
              type="button"
              className="text-link-btn"
              onClick={onOpenSubagents}
            >
              View all →
            </button>
          </div>
          <div className="subagent-list">
            {childrenSessions.map((child) => (
              <button
                key={child.sessionId}
                type="button"
                className="subagent-chip"
                onClick={() => onSelectSession(child.sessionId)}
              >
                <span
                  className="dot"
                  style={{ background: STATE_COLOR[child.state] }}
                />
                <span>{taskOf(child) ?? child.displayName}</span>
                <span className="subagent-state">
                  {STATE_LABEL[child.state]}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function formatClock(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return new Date(ts).toLocaleTimeString();
}
