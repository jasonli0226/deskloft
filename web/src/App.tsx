import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { AlertToggle } from "./alerts/AlertToggle";
import { KeyHoldNotice } from "./control/KeyHoldNotice";
import { InspectorPanel } from "./inspector/InspectorPanel";
import { stepSessionId } from "./inspector/inspectorData";
import { connectLabSocket, useLabStore } from "./store";
import { OverflowMenu } from "./OverflowMenu";
import { TokenPrompt } from "./TokenPrompt";
import { LoftScene } from "./scene/LoftScene";
import { computeLoftLayout, visibleSessions, type DeskSlots } from "./scene/layout.ts";
import { CAMERA_FOV, OVERVIEW_CAMERA_POS } from "./scene/room.ts";
import { resolveTheme, type TimeOfDayMode } from "./scene/lightingTheme";

const TIME_MODES: { id: TimeOfDayMode; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "day", label: "Day" },
  { id: "evening", label: "Evening" },
];

export function App() {
  const sessionsMap = useLabStore((s) => s.sessions);
  const selectedSessionId = useLabStore((s) => s.selectedSessionId);
  const connected = useLabStore((s) => s.connected);
  const tokenStatus = useLabStore((s) => s.tokenStatus);
  const demoMode = useLabStore((s) => s.demoMode);
  const timeMode = useLabStore((s) => s.timeMode);
  const showOffline = useLabStore((s) => s.showOffline);
  const hudVisible = useLabStore((s) => s.hudVisible);

  const selectSession = useLabStore((s) => s.selectSession);
  const setTimeMode = useLabStore((s) => s.setTimeMode);
  const toggleShowOffline = useLabStore((s) => s.toggleShowOffline);
  const toggleHud = useLabStore((s) => s.toggleHud);

  const [hidden, setHidden] = useState(false);
  const [clockMinute, setClockMinute] = useState(() =>
    Math.floor(Date.now() / 60_000)
  );
  const [cameraFocusNonce, setCameraFocusNonce] = useState(0);
  const [cameraResetNonce, setCameraResetNonce] = useState(0);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const urgentCycleRef = useRef(0);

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

  const urgentSessions = useMemo(
    () =>
      sessions.filter(
        (s) => s.state === "waiting_approval" || s.state === "error"
      ),
    [sessions]
  );

  const workingCount = useMemo(
    () =>
      sessions.filter((s) => s.state !== "offline" && s.state !== "idle")
        .length,
    [sessions]
  );

  // Offline desks that the toggle can hide; those of launched terminals always stay.
  const hideableCount = useMemo(
    () => sessions.length - visibleSessions(sessions, false).length,
    [sessions]
  );

  const visibleCount = sessions.length - layout.hiddenOfflineCount;

  const resetCamera = useCallback(() => {
    selectSession(null);
    setCameraResetNonce((n) => n + 1);
  }, [selectSession]);

  const focusSelectedDesk = useCallback(() => {
    setCameraFocusNonce((n) => n + 1);
  }, []);

  const jumpToNextUrgent = useCallback(() => {
    if (urgentSessions.length === 0) return;
    const next = urgentSessions[urgentCycleRef.current % urgentSessions.length];
    urgentCycleRef.current += 1;
    selectSession(next.sessionId);
  }, [urgentSessions, selectSession]);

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
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || e.metaKey || e.ctrlKey) {
        return;
      }

      if (e.code === "Space") {
        if (urgentSessions.length > 0) {
          e.preventDefault();
          jumpToNextUrgent();
        }
        return;
      }
      if (e.key === "Escape" || e.key === "0") {
        resetCamera();
        return;
      }
      if (e.key === "h" || e.key === "H") {
        toggleHud();
        return;
      }
      if (e.key === "[") {
        stepSelected(-1);
        return;
      }
      if (e.key === "]") {
        stepSelected(1);
        return;
      }
      if (e.key >= "1" && e.key <= "9") {
        const idx = Number(e.key) - 1;
        const desk = layout.primaryDesks[idx];
        if (desk) {
          selectSession(desk.session.sessionId);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    urgentSessions,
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

  const copyInstallCmd = () => {
    const cmd = "deskloft install-hooks --write";
    void navigator.clipboard?.writeText(cmd).then(() => {
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1800);
    });
  };

  return (
    <>
      {/* Keep the HUD bar mounted (hidden via CSS) so AlertToggle stays active when HUD is hidden */}
      <div className={`hud-bar${hudVisible ? "" : " hud-hidden"}`}>
        <div className="hud-pill">
          <span className="brand">DeskLoft</span>
          <span
            className="dot"
            style={{ background: connected ? "#22c55e" : "#ef4444" }}
          />
          <span>{connected ? "Connected" : "Reconnecting…"}</span>
          <span style={{ color: "#94a3b8" }}>|</span>
          <span>
            {workingCount} working · {visibleCount}{" "}
            {visibleCount === 1 ? "agent" : "agents"}
          </span>
          {demoMode && <span className="demo-tag">DEMO</span>}

          <div className="theme-switch" role="group" aria-label="Scene lighting">
            {TIME_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`theme-btn ${timeMode === m.id ? "active" : ""}`}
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

          <OverflowMenu
            agents={layout.withoutDesk}
            selectedSessionId={selectedSessionId}
            onSelect={selectSession}
          />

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

        {urgentSessions.length > 0 && (
          <button className="alert-btn" onClick={jumpToNextUrgent}>
            {urgentSessions.length === 1
              ? "1 agent needs attention →"
              : `${urgentSessions.length} agents need attention →`}
          </button>
        )}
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

      {/* 3D Procedural Office Loft */}
      <Canvas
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

      {hudVisible && connected && visibleCount === 0 && (
        <div className="empty-card">
          <div className="empty-title">Loft is ready — waiting for agents</div>
          <div className="empty-desc">
            Start a Claude Code session (after installing hooks) or launch the hub
            with <code>--demo</code> to preview simulated workers.
          </div>
          <div className="empty-cmd-row">
            <code className="empty-cmd">deskloft install-hooks --write</code>
            <button
              type="button"
              className="icon-pill-btn"
              onClick={copyInstallCmd}
            >
              {copiedCmd ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      )}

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
