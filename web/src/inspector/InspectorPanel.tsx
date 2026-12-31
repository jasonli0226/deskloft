import { useEffect, useMemo, useRef, useState } from "react";
import { toggleSessionMuted, useSessionMuted } from "../alerts/mutedSessions";
import { ControlTab } from "../control/ControlTab";
import { useInspectorTabs } from "../control/useInspectorTabs";
import { fullName, taskOf, titleOf } from "../scene/deskLabelModel";
import { dismissSession } from "../sessionsApi";
import { useLabStore } from "../store";
import { AGENT_ACCENT, STATE_COLOR, type AgentSession } from "../types";
import { ApprovalDetails } from "./ApprovalDetails";
import { InspectorOverviewTab } from "./InspectorOverviewTab";
import { InspectorSubagentsTab } from "./InspectorSubagentsTab";
import { InspectorTabList, TAB_PANEL_ID, tabId, type TabItem } from "./InspectorTabList";
import { InspectorTimelineTab } from "./InspectorTimelineTab";
import {
  AGENT_KIND_LABEL,
  INSPECTOR_MAX_WIDTH,
  INSPECTOR_WIDE_WIDTH,
  NO_ERROR_DETAILS,
  STATE_LABEL,
  clampInspectorWidth,
  defaultInspectorWidth,
  describeFocusBanner,
  formatDuration,
  formatErrorRate,
  formatRelativeTime,
} from "./inspectorData";
import { widthForKey } from "./tabKeys";
import { useCopyFeedback } from "./useCopyFeedback";
import { useInspectorFocus } from "./useInspectorFocus";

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
  onFocusDesk: () => void;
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
  onFocusDesk,
  onStep,
  onClose,
}: InspectorPanelProps) {
  const [width, setWidth] = useState<number>(loadInitialWidth);
  const [dragging, setDragging] = useState(false);
  /** Session whose Errors count was clicked, so its timeline opens with that filter. */
  const [errorsOpenedFor, setErrorsOpenedFor] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [dismissing, setDismissing] = useState(false);
  const [dismissError, setDismissError] = useState<string | null>(null);
  const widthRef = useRef(width);
  widthRef.current = width;
  const activeSessionRef = useRef(session.sessionId);
  activeSessionRef.current = session.sessionId;

  const { panelRef, titleRef } = useInspectorFocus();
  const { copiedKey, copy } = useCopyFeedback();
  const isMuted = useSessionMuted(session.sessionId);

  const hasSubagentTab =
    childrenSessions.length > 0 || parent !== null || siblings.length > 0;
  const { activeTab, setTab, isExpanded, panelWidth, toggleExpand } =
    useInspectorTabs(session, hasSubagentTab, width);

  // Tick every second while open so uptime and last-active stay live.
  useEffect(() => {
    setNowMs(Date.now());
    setDismissing(false);
    setDismissError(null);
    setErrorsOpenedFor(null);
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

  const widthLimits = {
    min: clampInspectorWidth(0, window.innerWidth),
    max: clampInspectorWidth(INSPECTOR_MAX_WIDTH, window.innerWidth),
  };
  const isWide = width >= 600;
  const toggleWidthMode = () => {
    const viewport = window.innerWidth;
    const target = isWide
      ? defaultInspectorWidth(viewport)
      : clampInspectorWidth(INSPECTOR_WIDE_WIDTH, viewport);
    setWidth(target);
    saveWidth(target);
  };

  const handleDismiss = async () => {
    const targetId = session.sessionId;
    setDismissing(true);
    setDismissError(null);
    const result = await dismissSession(targetId);
    if (result.ok) {
      useLabStore
        .getState()
        .applyMessage({ kind: "session_removed", session_id: targetId });
      return;
    }
    if (activeSessionRef.current === targetId) {
      setDismissing(false);
      setDismissError(result.error ?? "Failed to dismiss desk");
    }
  };

  const banner = useMemo(() => describeFocusBanner(session, parent), [session, parent]);
  const startedMs = Date.parse(session.startedAt);
  const uptimeText = Number.isNaN(startedMs)
    ? "—"
    : formatDuration(nowMs - startedMs);
  const lastActiveText = formatRelativeTime(session.lastEventAt, nowMs);
  const subagentCount = childrenSessions.length || session.metrics.activeSubagents;
  const subagentTabCount =
    childrenSessions.length || siblings.length || (parent ? 1 : 0);
  const tabs: TabItem[] = [
    { id: "overview", label: "Overview" },
    { id: "timeline", label: "Timeline", count: session.recentActivity.length },
    ...(hasSubagentTab
      ? [{ id: "subagents" as const, label: "Sub-Agents", count: subagentTabCount }]
      : []),
    ...(session.terminalId ? [{ id: "control" as const, label: "Control" }] : []),
  ];
  const errorRate = formatErrorRate(
    session.metrics.toolCalls,
    session.metrics.errors
  );
  const accent = AGENT_ACCENT[session.agentKind];
  const stateColor = STATE_COLOR[session.state];
  const task = taskOf(session);

  return (
    <aside
      ref={panelRef}
      className={`drawer${dragging ? " drawer-resizing" : ""}`}
      style={{ width: panelWidth }}
      aria-label="Agent Inspector"
    >
      {!isExpanded && (
        <div
          className="drawer-resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize inspector panel"
          aria-valuenow={width}
          aria-valuemin={widthLimits.min}
          aria-valuemax={widthLimits.max}
          tabIndex={0}
          onKeyDown={(e) => {
            const next = widthForKey(e.key, width, widthLimits);
            if (next === null) return;
            e.preventDefault();
            setWidth(next);
            saveWidth(next);
          }}
          onPointerDown={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
        />
      )}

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
              onClick={onFocusDesk}
              title="Re-center 3D camera on this agent"
            >
              Focus
            </button>
            <button
              type="button"
              className={`toolbar-btn${isMuted ? " toolbar-btn-muted" : ""}`}
              aria-pressed={isMuted}
              onClick={() => toggleSessionMuted(session.sessionId)}
              title={
                isMuted
                  ? "Approval alerts are muted for this session — click to unmute"
                  : "Mute approval chime & notifications for this session only"
              }
            >
              {isMuted ? "Muted" : "Mute"}
            </button>
            {/* The hub refuses to dismiss the desk of a launched terminal. */}
            {!session.terminalId && (
              <button
                type="button"
                className="toolbar-btn toolbar-btn-danger"
                disabled={dismissing}
                onClick={() => void handleDismiss()}
                title="Remove this desk from the loft immediately (DELETE /api/v1/sessions/:id)"
              >
                {dismissing ? "Dismissing…" : "Dismiss"}
              </button>
            )}
            {!isExpanded && (
              <button
                type="button"
                className="toolbar-btn width-btn"
                onClick={toggleWidthMode}
                title={isWide ? "Switch to compact width" : "Expand to wide view"}
              >
                {isWide ? "Compact" : "Wide"}
              </button>
            )}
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
          <h2 ref={titleRef} className="drawer-title" tabIndex={-1}>{titleOf(session)}</h2>
          <div className="inspector-timing">
            <span>Up {uptimeText}</span>
            <span className="timing-sep">·</span>
            <span>Active {lastActiveText}</span>
          </div>
        </div>
        {task && <p className="drawer-task">{task}</p>}

        {parent && (
          <button
            type="button"
            className="link-chip"
            onClick={() => onSelectSession(parent.sessionId)}
          >
            ↑ Parent: {fullName(parent)}
          </button>
        )}

        {dismissError && (
          <div className="dismiss-error" role="alert">
            {dismissError}
          </div>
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
        {banner.detail && !banner.approval?.command && (
          <div className="focus-banner-detail">{banner.detail}</div>
        )}
        {banner.approval && (
          <ApprovalDetails
            approval={banner.approval}
            nowMs={nowMs}
            onOpenControl={activeTab === "control" ? null : () => setTab("control")}
          />
        )}
        {banner.errorReason && (
          <div className="focus-banner-reason">
            <code className="detail-code detail-error">{banner.errorReason}</code>
            <button
              type="button"
              className="mini-copy-btn"
              onClick={() => copy("error", banner.errorReason!)}
            >
              {copiedKey === "error" ? "Copied" : "Copy"}
            </button>
          </div>
        )}
        {banner.tone === "error" && !banner.errorReason && (
          <div className="focus-banner-detail">{NO_ERROR_DETAILS}</div>
        )}
      </section>

      <InspectorTabList
        tabs={tabs}
        activeTab={activeTab}
        onChoose={(tab) => {
          if (tab === "timeline") setErrorsOpenedFor(null);
          setTab(tab);
        }}
      />

      {/* Tab Body */}
      <div
        className="inspector-body"
        id={TAB_PANEL_ID}
        role="tabpanel"
        aria-labelledby={tabId(activeTab)}
      >
        {activeTab === "overview" && (
          <InspectorOverviewTab
            key={session.sessionId}
            session={session}
            childrenSessions={childrenSessions}
            subagentCount={subagentCount}
            errorRate={errorRate}
            nowMs={nowMs}
            onSelectSession={onSelectSession}
            onOpenSubagents={() => setTab("subagents")}
            onOpenErrors={() => {
              setErrorsOpenedFor(session.sessionId);
              setTab("timeline");
            }}
          />
        )}

        {activeTab === "timeline" && (
          <InspectorTimelineTab
            key={session.sessionId}
            session={session}
            nowMs={nowMs}
            initialFilter={errorsOpenedFor === session.sessionId ? "errors" : "all"}
          />
        )}

        {activeTab === "subagents" && (
          <InspectorSubagentsTab
            parent={parent}
            childrenSessions={childrenSessions}
            siblings={siblings}
            nowMs={nowMs}
            onSelectSession={onSelectSession}
          />
        )}

        {/* No session key: the terminal stays when its session changes. */}
        {activeTab === "control" && (
          <ControlTab session={session} isExpanded={isExpanded} onToggleExpand={toggleExpand} />
        )}
      </div>
    </aside>
  );
}
