import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas } from "@react-three/fiber";
import {
  attentionQueue,
  countWorking,
  describeApprovals,
  describeErrors,
  nextInQueue,
  pageTitle,
} from "./attentionQueue";
import { AgentMenu } from "./AgentMenu";
import { allAgentRows, waitingAgentRows } from "./agentRows";
import { AlertToggle } from "./alerts/AlertToggle";
import { ApprovalAnnouncer } from "./alerts/ApprovalAnnouncer";
import { KeyHoldNotice } from "./control/KeyHoldNotice";
import { useLaunchStore } from "./control/launchStore";
import { NewAgentButton } from "./control/NewAgentButton";
import { NewAgentDialog } from "./control/NewAgentDialog";
import { ConnectionLostNotice } from "./ConnectionLostNotice";
import { EmptyState } from "./EmptyState";
import { InspectorPanel } from "./inspector/InspectorPanel";
import { stepSessionId } from "./inspector/inspectorData";
import { connectLabSocket, useLabStore } from "./store";
import { SettingsMenu } from "./SettingsMenu";
import { SourceWarning } from "./SourceStatus";
import { TokenPrompt } from "./TokenPrompt";
import { LoftScene } from "./scene/LoftScene";
import { computeLoftLayout, visibleSessions, type DeskSlots } from "./scene/layout.ts";
import { CAMERA_FOV, OVERVIEW_CAMERA_POS } from "./scene/room.ts";
import { resolveTheme, type TimeOfDayMode } from "./scene/lightingTheme";
import { handleLoftShortcut } from "./shortcuts";
import { useHubHealth } from "./useHubHealth";
import type { AgentSession } from "./types";

const TIME_MODES: { id: TimeOfDayMode; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "day", label: "Day" },
  { id: "evening", label: "Evening" },
];

export function App() {
  const sessionsMap = useLabStore((s) => s.sessions);
  const selectedSessionId = useLabStore((s) => s.selectedSessionId);
  const connected = useLabStore((s) => s.connected);
  const health = useHubHealth(connected);
  const connectionLost = useLabStore((s) => s.lostAt !== null);
  const tokenStatus = useLabStore((s) => s.tokenStatus);
  const demoMode = useLabStore((s) => s.demoMode);
  const timeMode = useLabStore((s) => s.timeMode);
  const showOffline = useLabStore((s) => s.showOffline);
  const hudVisible = useLabStore((s) => s.hudVisible);

  const selectSession = useLabStore((s) => s.selectSession);
  const openSession = useLabStore((s) => s.openSession);
  const setTimeMode = useLabStore((s) => s.setTimeMode);
  const toggleShowOffline = useLabStore((s) => s.toggleShowOffline);
  const toggleHud = useLabStore((s) => s.toggleHud);

  const [hidden, setHidden] = useState(false);
  const [clockMinute, setClockMinute] = useState(() =>
    Math.floor(Date.now() / 60_000)
  );
  const [cameraFocusNonce, setCameraFocusNonce] = useState(0);
  const [cameraResetNonce, setCameraResetNonce] = useState(0);

  useEffect(() => {
    if (tokenStatus !== "ok") return;
    return connectLabSocket();
  }, [tokenStatus]);

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    const tick = window.setInterval(() => {
      setClockMinute(Math.floor(Date.now() / 60_000));
    }, 60_000);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(tick);
    };
  }, []);

  const resolvedTheme = useMemo(
    () => resolveTheme(timeMode, new Date(clockMinute * 60_000)),
    [timeMode, clockMinute]
  );

  const sessions = useMemo(
    () =>
      Object.values(sessionsMap).sort((a, b) =>
        a.sessionId.localeCompare(b.sessionId)
      ),
    [sessionsMap]
  );

  // The last slots are an input of the next layout, so that agents keep their desks.
  const deskSlotsRef = useRef<DeskSlots>(new Map());
  const layout = useMemo(
    () => computeLoftLayout(sessions, showOffline, deskSlotsRef.current),
    [sessions, showOffline]
  );
  useEffect(() => {
    deskSlotsRef.current = layout.slots;
  }, [layout]);

  const { approvals, errors } = useMemo(() => attentionQueue(sessions), [sessions]);
  const workingCount = useMemo(() => countWorking(sessions), [sessions]);

  useEffect(() => {
    document.title = pageTitle(approvals.length, connectionLost);
  }, [approvals.length, connectionLost]);

  // Offline desks that the toggle can hide; those of launched terminals always stay.
  const hideableCount = useMemo(
    () => sessions.length - visibleSessions(sessions, false).length,
    [sessions]
  );

  const visibleCount = sessions.length - layout.hiddenOfflineCount;
  const agentCount = `${visibleCount} ${visibleCount === 1 ? "agent" : "agents"}`;
  const agentRows = useMemo(() => allAgentRows(layout), [layout]);

  const resetCamera = useCallback(() => {
    selectSession(null);
    setCameraResetNonce((n) => n + 1);
  }, [selectSession]);

  const focusSelectedDesk = useCallback(() => {
    setCameraFocusNonce((n) => n + 1);
  }, []);

  const selectNextOf = useCallback(
    (queue: AgentSession[]) => {
      const next = nextInQueue(queue, selectedSessionId);
      if (!next) return;
      // The user needs the Inspector to see what an approval is about.
      if (approvals.some((s) => s.sessionId === next)) openSession(next);
      else selectSession(next);
    },
    [approvals, selectedSessionId, selectSession, openSession]
  );

  const jumpToNextUrgent = useCallback(
    () => selectNextOf([...approvals, ...errors]),
    [selectNextOf, approvals, errors]
  );

  const visibleSessionIds = useMemo(
    () => [
      ...layout.primaryDesks.map((d) => d.session.sessionId),
      ...layout.subagentPods.map((p) => p.session.sessionId),
      ...layout.primaryDesks.flatMap((d) => d.withoutPod.map((s) => s.sessionId)),
      ...layout.withoutDesk.flatMap((a) =>
        [a.session, ...a.subagents].map((s) => s.sessionId)
      ),
    ],
    [layout]
  );

  const stepSelected = useCallback(
    (delta: -1 | 1) => {
      const next = stepSessionId(visibleSessionIds, selectedSessionId, delta);
      if (next) selectSession(next);
    },
    [visibleSessionIds, selectedSessionId, selectSession]
  );

  // Global keyboard shortcuts (Space: next alert, 1-9: desk, [/]: step, Esc/0: reset, H: HUD)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      handleLoftShortcut(e, {
        isDialogOpen: useLaunchStore.getState().isOpen,
        hasUrgent: approvals.length + errors.length > 0,
        jumpToNextUrgent,
        resetCamera,
        toggleHud,
        stepSelected,
        selectDesk: (idx) => {
          const desk = layout.primaryDesks[idx];
          if (desk) {
            selectSession(desk.session.sessionId);
          }
        },
      });
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    approvals,
    errors,
    jumpToNextUrgent,
    resetCamera,
    toggleHud,
    stepSelected,
    layout.primaryDesks,
    selectSession,
  ]);

  const selected = selectedSessionId ? sessionsMap[selectedSessionId] : null;
  const selectedChildren = useMemo(
    () =>
      selected
        ? sessions.filter((s) => s.parentSessionId === selected.sessionId)
        : [],
    [selected, sessions]
  );
  const selectedParent =
    selected?.parentSessionId ? sessionsMap[selected.parentSessionId] : null;
  const selectedSiblings = useMemo(
    () =>
      selected?.parentSessionId
        ? sessions.filter(
            (s) =>
              s.parentSessionId === selected.parentSessionId &&
              s.sessionId !== selected.sessionId
          )
        : [],
    [selected, sessions]
  );
  const selectedStepPosition = useMemo(() => {
    if (!selectedSessionId || visibleSessionIds.length === 0) return null;
    const idx = visibleSessionIds.indexOf(selectedSessionId);
    if (idx === -1) return null;
    return { index: idx, total: visibleSessionIds.length };
  }, [selectedSessionId, visibleSessionIds]);

  return (
    <>
      {/* Keep the pill mounted (hidden via CSS) so AlertToggle stays active when HUD is hidden */}
      <div className="hud-bar">
        <div className={`hud-pill${hudVisible ? "" : " hud-hidden"}`}>
          <span className="brand">DeskLoft</span>
          <span
            className="dot"
            style={{ background: connected ? "#22c55e" : "#ef4444" }}
          />
          <span>{connected ? "Connected" : "Reconnecting…"}</span>
          <span className="hud-separator">|</span>
          <span className={connectionLost ? "stale-count" : undefined}>
            {workingCount} working{visibleCount === 0 && " · 0 agents"}
          </span>
          {visibleCount > 0 && (
            <AgentMenu
              label={`${agentCount} ▾`}
              description="All agents"
              rows={agentRows}
              selectedSessionId={selectedSessionId}
              onSelect={selectSession}
            />
          )}
          {demoMode && <span className="demo-tag">DEMO</span>}
          <SourceWarning health={health} />
          <NewAgentButton />

          <SettingsMenu>
            <div className="theme-switch" role="group" aria-label="Scene lighting">
              {TIME_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`theme-btn ${timeMode === m.id ? "active" : ""}`}
                  aria-pressed={timeMode === m.id}
                  onClick={() => setTimeMode(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <AlertToggle />

            {hideableCount > 0 && (
              <button
                type="button"
                className="icon-pill-btn"
                onClick={toggleShowOffline}
                title="Toggle recently exited offline desks"
              >
                {showOffline
                  ? `Hide offline (${hideableCount})`
                  : `Show offline (${layout.hiddenOfflineCount})`}
              </button>
            )}
          </SettingsMenu>

          {layout.withoutDesk.length > 0 && (
            <AgentMenu
              label={`+${layout.withoutDesk.length} more`}
              description="Agents without a desk"
              rows={waitingAgentRows(layout.withoutDesk)}
              selectedSessionId={selectedSessionId}
              onSelect={selectSession}
            />
          )}

          {selectedSessionId && (
            <button
              type="button"
              className="icon-pill-btn"
              onClick={resetCamera}
              title="Reset camera overview (Esc / 0)"
            >
              Overview
            </button>
          )}
        </div>

        <div className="alert-group">
          {hudVisible && errors.length > 0 && (
            <button className="alert-btn alert-btn-quiet" onClick={() => selectNextOf(errors)}>
              {describeErrors(errors.length)}
            </button>
          )}
          {approvals.length > 0 && (
            <button className="alert-btn" onClick={() => selectNextOf(approvals)}>
              {describeApprovals(approvals.length)} →
            </button>
          )}
        </div>
      </div>

      {!hudVisible && (
        <button
          type="button"
          className="hud-restore-btn"
          onClick={toggleHud}
        >
          Show HUD (H)
        </button>
      )}

      <ApprovalAnnouncer approvals={approvals} />

      {/* 3D Procedural Office Loft */}
      <Canvas
        role="img"
        aria-label={`3D office with ${agentCount}. The agent menu lists them all.`}
        className={connectionLost ? "loft loft-stale" : "loft"}
        shadows
        dpr={[1, 2]}
        frameloop={hidden ? "demand" : "always"}
        camera={{ position: OVERVIEW_CAMERA_POS, fov: CAMERA_FOV }}
      >
        <LoftScene
          sessions={sessions}
          layout={layout}
          selectedSessionId={selectedSessionId}
          onSelectSession={selectSession}
          theme={resolvedTheme}
          showOffline={showOffline}
          cameraFocusNonce={cameraFocusNonce}
          cameraResetNonce={cameraResetNonce}
        />
      </Canvas>

      {/* Onboarding Empty State (Real Hub Mode with 0 visible agents) */}
      <TokenPrompt />

      <ConnectionLostNotice />

      {hudVisible && connected && visibleCount === 0 && <EmptyState health={health} />}

      {/* Subtle Keyboard Shortcut Strip */}
      {hudVisible && (
        <div className="shortcut-bar">
          <span>
            <kbd>Space</kbd> Next alert
          </span>
          <span>
            <kbd>1-9</kbd> Desk
          </span>
          <span>
            <kbd>[</kbd>
            <kbd>]</kbd> Prev/Next
          </span>
          <span>
            <kbd>Esc</kbd> Overview
          </span>
          <span>
            <kbd>H</kbd> HUD
          </span>
        </div>
      )}

      <NewAgentDialog />
      <KeyHoldNotice />

      {/* Right-Side Resizable Agent Inspector Panel */}
      {hudVisible && selected && (
        <InspectorPanel
          session={selected}
          parent={selectedParent}
          childrenSessions={selectedChildren}
          siblings={selectedSiblings}
          stepPosition={selectedStepPosition}
          onSelectSession={selectSession}
          onFocusDesk={focusSelectedDesk}
          onStep={stepSelected}
          onClose={resetCamera}
        />
      )}
    </>
  );
}
