import { useEffect, useMemo, useRef, useState } from "react";
import { AGENT_ACCENT, STATE_COLOR, type AgentSession } from "../types";
import {
  AGENT_KIND_LABEL,
  INSPECTOR_WIDE_WIDTH,
  STATE_LABEL,
  clampInspectorWidth,
  computeStateBreakdown,
  defaultInspectorWidth,
  describeFocusBanner,
  extractRecentTargets,
  formatDuration,
  formatErrorRate,
  formatPid,
  formatRelativeTime,
  shortenSessionId,
} from "./inspectorData";

type InspectorTab = "overview" | "timeline" | "subagents";

const WIDTH_STORAGE_KEY = "deskloft.inspectorWidth";

function loadInitialWidth(): number {
  const viewport = typeof window !== "undefined" ? window.innerWidth : 1280;
  try {
    const raw = window.localStorage.getItem(WIDTH_STORAGE_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) {
        return clampInspectorWidth(parsed, viewport);
      }
    }
  } catch {
    // Storage access can be blocked; fall back to responsive default.
  }
  return defaultInspectorWidth(viewport);
}

function saveWidth(width: number): void {
  try {
    window.localStorage.setItem(WIDTH_STORAGE_KEY, String(width));
  } catch {
    // Ignore storage access errors.
  }
}

export interface InspectorPanelProps {
  session: AgentSession;
  parent: AgentSession | null;
  childrenSessions: AgentSession[];
  siblings: AgentSession[];
  stepPosition: { index: number; total: number } | null;
  onSelectSession: (sessionId: string) => void;
  onStep: (delta: -1 | 1) => void;
  onClose: () => void;
}

export function InspectorPanel({
  session,
  parent,
  childrenSessions,
  siblings,
  stepPosition,
  onSelectSession,
  onStep,
  onClose,
}: InspectorPanelProps) {
  const [width, setWidth] = useState<number>(loadInitialWidth);
  const [dragging, setDragging] = useState(false);
  const [tab, setTab] = useState<InspectorTab>("overview");
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const widthRef = useRef(width);
  widthRef.current = width;

  const hasSubagentTab = childrenSessions.length > 0 || parent !== null;
  const activeTab: InspectorTab =
    tab === "subagents" && !hasSubagentTab ? "overview" : tab;

  // Tick every second while open so uptime and last-active stay live.
  useEffect(() => {
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [session.sessionId]);

  // Keep panel width clamped if the browser viewport resizes.
  useEffect(() => {
    const onResize = () => {
      setWidth((w) => clampInspectorWidth(w, window.innerWidth));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Drag left-edge resize handle smoothly between 380px and 780px.
  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => {
      const next = clampInspectorWidth(
        window.innerWidth - e.clientX - 16,
        window.innerWidth
      );
      setWidth(next);
    };
    const onUp = () => {
      setDragging(false);
      saveWidth(widthRef.current);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [dragging]);

  const isWide = width >= 600;
  const toggleWidthMode = () => {
    const viewport = window.innerWidth;
    const target = isWide
      ? defaultInspectorWidth(viewport)
      : clampInspectorWidth(INSPECTOR_WIDE_WIDTH, viewport);
    setWidth(target);
    saveWidth(target);
  };

  const banner = useMemo(() => describeFocusBanner(session), [session]);
  const breakdown = useMemo(
    () => computeStateBreakdown(session.recentActivity),
    [session.recentActivity]
  );
  const recentTargets = useMemo(
    () => extractRecentTargets(session.recentActivity, 8),
    [session.recentActivity]
  );

  const startedMs = Date.parse(session.startedAt);
  const uptimeText = Number.isNaN(startedMs)
    ? "—"
    : formatDuration(nowMs - startedMs);
  const lastActiveText = formatRelativeTime(session.lastEventAt, nowMs);
  const subagentCount = childrenSessions.length || session.metrics.activeSubagents;
  const errorRate = formatErrorRate(
    session.metrics.toolCalls,
    session.metrics.errors
  );
  const accent = AGENT_ACCENT[session.agentKind];
  const stateColor = STATE_COLOR[session.state];

  return (
    <aside
      className={`drawer${dragging ? " drawer-resizing" : ""}`}
      style={{ width }}
      aria-label="Agent Inspector"
    >
      <div
        className="drawer-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize inspector panel"
        onPointerDown={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
      />

      {/* Header */}
      <header className="inspector-header">
        <div className="inspector-header-top">
          <div className="inspector-badges">
            <span
              className="kind-badge"
              style={{
                borderColor: `${accent}66`,
                background: `${accent}1f`,
                color: accent,
              }}
            >
              {AGENT_KIND_LABEL[session.agentKind]}
            </span>
            <span
              className="state-pill"
              style={{
                borderColor: `${stateColor}55`,
                background: `${stateColor}1c`,
                color: stateColor,
              }}
            >
              <span className="dot" style={{ background: stateColor }} />
              {STATE_LABEL[session.state]}
            </span>
          </div>

          <div className="inspector-toolbar">
            {stepPosition && stepPosition.total > 1 && (
              <div className="step-group" role="group" aria-label="Switch agent">
                <button
                  type="button"
                  className="toolbar-btn"
                  onClick={() => onStep(-1)}
                  title="Previous agent ([)"
                  aria-label="Previous agent"
                >
                  ‹
                </button>
                <span className="step-counter">
                  {stepPosition.index + 1}/{stepPosition.total}
                </span>
                <button
                  type="button"
                  className="toolbar-btn"
                  onClick={() => onStep(1)}
                  title="Next agent (])"
                  aria-label="Next agent"
                >
                  ›
                </button>
              </div>
            )}
            <button
              type="button"
              className="toolbar-btn"
              onClick={toggleWidthMode}
              title={isWide ? "Switch to compact width" : "Expand to wide view"}
            >
              {isWide ? "Compact" : "Wide"}
            </button>
            <button
              type="button"
              className="close-btn"
              onClick={onClose}
              title="Close inspector (Esc)"
              aria-label="Close inspector"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="inspector-title-row">
          <h2 className="drawer-title">{session.displayName}</h2>
          <div className="inspector-timing">
            <span>Up {uptimeText}</span>
            <span className="timing-sep">·</span>
            <span>Active {lastActiveText}</span>
          </div>
        </div>

        {parent && (
          <button
            type="button"
            className="link-chip"
            onClick={() => onSelectSession(parent.sessionId)}
          >
            ↑ Parent: {parent.displayName}
          </button>
        )}
      </header>

      {/* Live Focus Banner */}
      <section className={`focus-banner focus-banner-${banner.tone}`}>
        <div className="focus-banner-head">
          <span className="focus-banner-title">{banner.headline}</span>
          {banner.toolLabel && (
            <code className="focus-tool-chip">{banner.toolLabel}</code>
          )}
        </div>
        {banner.detail && (
          <div className="focus-banner-detail">{banner.detail}</div>
        )}
      </section>

      {/* Tabs */}
      <nav className="inspector-tabs" role="tablist" aria-label="Inspector sections">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "overview"}
          className={`inspector-tab${activeTab === "overview" ? " active" : ""}`}
          onClick={() => setTab("overview")}
        >
          Overview
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "timeline"}
          className={`inspector-tab${activeTab === "timeline" ? " active" : ""}`}
          onClick={() => setTab("timeline")}
        >
          Timeline
          <span className="tab-count">{session.recentActivity.length}</span>
        </button>
        {hasSubagentTab && (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "subagents"}
            className={`inspector-tab${activeTab === "subagents" ? " active" : ""}`}
            onClick={() => setTab("subagents")}
          >
            Sub-Agents
            <span className="tab-count">
              {childrenSessions.length || siblings.length}
            </span>
          </button>
        )}
      </nav>

      {/* Tab Body */}
      <div className="inspector-body">
        {activeTab === "overview" && (
          <OverviewTab
            session={session}
            childrenSessions={childrenSessions}
            subagentCount={subagentCount}
            errorRate={errorRate}
            breakdown={breakdown}
            recentTargets={recentTargets}
            nowMs={nowMs}
            onSelectSession={onSelectSession}
            onOpenSubagents={() => setTab("subagents")}
          />
        )}

        {activeTab === "timeline" && (
          <TimelineTab session={session} nowMs={nowMs} />
        )}

        {activeTab === "subagents" && (
          <SubagentsTab
            parent={parent}
            childrenSessions={childrenSessions}
            siblings={siblings}
            onSelectSession={onSelectSession}
          />
        )}
      </div>

      {/* Control Footer — omitted on read-only sessions */}
      {session.controlMode !== "readonly" && (
        <div className="control-footer">
          <span className="control-mode-tag">{session.controlMode}</span>
          <span>Interactive control plane lands in Phase 3 (#9).</span>
        </div>
      )}
    </aside>
  );
}

interface OverviewTabProps {
  session: AgentSession;
  childrenSessions: AgentSession[];
  subagentCount: number;
  errorRate: string;
  breakdown: ReturnType<typeof computeStateBreakdown>;
  recentTargets: ReturnType<typeof extractRecentTargets>;
  nowMs: number;
  onSelectSession: (sessionId: string) => void;
  onOpenSubagents: () => void;
}

function OverviewTab({
  session,
  childrenSessions,
  subagentCount,
  errorRate,
  breakdown,
  recentTargets,
  nowMs,
  onSelectSession,
  onOpenSubagents,
}: OverviewTabProps) {
  return (
    <div className="inspector-stack">
      {/* KPI Metrics */}
      <div className="kpi-row">
        <div className="meta-card">
          <div className="meta-label">Tool Calls</div>
          <div className="kpi-value">{session.metrics.toolCalls}</div>
        </div>
        <div className="meta-card">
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
        </div>
        <div className="meta-card">
          <div className="meta-label">Sub-Agents</div>
          <div className="kpi-value">{subagentCount}</div>
        </div>
      </div>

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
            <div className="breakdown-bar" role="img" aria-label="Activity state proportions">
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

      {/* Deduplicated Recent Files & Commands */}
      <section className="inspector-section">
        <div className="section-heading">Recent Files &amp; Commands</div>
        {recentTargets.length > 0 ? (
          <div className="target-list">
            {recentTargets.map((item) => (
              <div className="target-row" key={item.target}>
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
              </div>
            ))}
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
                <span>{child.displayName}</span>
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

function TimelineTab({
  session,
  nowMs,
}: {
  session: AgentSession;
  nowMs: number;
}) {
  const reversed = useMemo(
    () => [...session.recentActivity].reverse(),
    [session.recentActivity]
  );

  if (reversed.length === 0) {
    return <div className="muted-empty">No recent activity recorded yet.</div>;
  }

  return (
    <div className="timeline">
      {reversed.map((item, idx) => (
        <div className="timeline-item" key={`${item.timestamp}-${idx}`}>
          <div className="timeline-item-head">
            <span
              className="timeline-item-tool"
              style={{ color: STATE_COLOR[item.state] }}
            >
              <span
                className="dot"
                style={{ background: STATE_COLOR[item.state] }}
              />
              {item.toolName ?? STATE_LABEL[item.state]}
            </span>
            <span className="timeline-item-time">
              {formatRelativeTime(item.timestamp, nowMs)} ·{" "}
              {new Date(item.timestamp).toLocaleTimeString()}
            </span>
          </div>
          {item.target && (
            <div className="timeline-item-target">{item.target}</div>
          )}
        </div>
      ))}
    </div>
  );
}

function SubagentsTab({
  parent,
  childrenSessions,
  siblings,
  onSelectSession,
}: {
  parent: AgentSession | null;
  childrenSessions: AgentSession[];
  siblings: AgentSession[];
  onSelectSession: (sessionId: string) => void;
}) {
  return (
    <div className="inspector-stack">
      {parent && (
        <section className="inspector-section">
          <div className="section-heading">Parent Session</div>
          <SessionRelationCard
            session={parent}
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
  onClick,
}: {
  session: AgentSession;
  onClick: () => void;
}) {
  const color = STATE_COLOR[session.state];
  return (
    <button type="button" className="relation-card" onClick={onClick}>
      <div className="relation-card-head">
        <span className="relation-card-name">
          <span className="dot" style={{ background: color }} />
          {session.displayName}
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
    </button>
  );
}
