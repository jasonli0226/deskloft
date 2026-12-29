import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { AlertToggle } from "./alerts/AlertToggle";
import { connectLabSocket, useLabStore } from "./store";
import { LoftScene } from "./scene/LoftScene";
import {
  OVERVIEW_CAMERA_POS,
  computeLoftLayout,
} from "./scene/layout.ts";
import { resolveTheme, type TimeOfDayMode } from "./scene/lightingTheme";
import { AGENT_ACCENT, STATE_COLOR } from "./types";

const TIME_MODES: { id: TimeOfDayMode; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "day", label: "Day" },
  { id: "evening", label: "Evening" },
];

export function App() {
  const sessionsMap = useLabStore((s) => s.sessions);
  const selectedSessionId = useLabStore((s) => s.selectedSessionId);
  const connected = useLabStore((s) => s.connected);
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
  const [cameraResetNonce, setCameraResetNonce] = useState(0);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const urgentCycleRef = useRef(0);

  useEffect(() => {
    const disconnect = connectLabSocket();
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    const tick = window.setInterval(() => {
      setClockMinute(Math.floor(Date.now() / 60_000));
    }, 60_000);
    return () => {
      disconnect();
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

  const layout = useMemo(
    () => computeLoftLayout(sessions, showOffline),
    [sessions, showOffline]
  );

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

  const liveCount = useMemo(
    () => sessions.filter((s) => s.state !== "offline").length,
    [sessions]
  );

  const visibleCount = showOffline ? sessions.length : liveCount;

  const resetCamera = useCallback(() => {
    selectSession(null);
    setCameraResetNonce((n) => n + 1);
  }, [selectSession]);

  const jumpToNextUrgent = useCallback(() => {
    if (urgentSessions.length === 0) return;
    const next = urgentSessions[urgentCycleRef.current % urgentSessions.length];
    urgentCycleRef.current += 1;
    selectSession(next.sessionId);
  }, [urgentSessions, selectSession]);

  // Global keyboard shortcuts (Space: next alert, 1-9: desk, Esc/0: reset, H: HUD)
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

          {sessions.length - liveCount > 0 && (
            <button
              type="button"
              className="icon-pill-btn"
              onClick={toggleShowOffline}
              title="Toggle recently exited offline desks"
            >
              {showOffline
                ? `Hide offline (${sessions.length - liveCount})`
                : `Show offline (${layout.hiddenOfflineCount})`}
            </button>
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
        camera={{ position: OVERVIEW_CAMERA_POS, fov: 42 }}
      >
        <LoftScene
          sessions={sessions}
          selectedSessionId={selectedSessionId}
          onSelectSession={selectSession}
          theme={resolvedTheme}
          showOffline={showOffline}
          cameraResetNonce={cameraResetNonce}
        />
      </Canvas>

      {/* Onboarding Empty State (Real Hub Mode with 0 visible agents) */}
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
            <kbd>Esc</kbd> Overview
          </span>
          <span>
            <kbd>H</kbd> HUD
          </span>
        </div>
      )}

      {/* Right-Side Desk Inspector Drawer */}
      {hudVisible && selected && (
        <aside className="drawer">
          <div className="drawer-header">
            <div>
              <h2 className="drawer-title">
                <span
                  className="dot"
                  style={{
                    background: AGENT_ACCENT[selected.agentKind],
                    marginRight: 8,
                  }}
                />
                {selected.displayName}
              </h2>
              <div className="drawer-sub">
                {selected.hostId} · {selected.workspacePath}
              </div>
              {selectedParent && (
                <button
                  type="button"
                  className="link-chip"
                  onClick={() => selectSession(selectedParent.sessionId)}
                >
                  ↑ Parent: {selectedParent.displayName}
                </button>
              )}
            </div>
            <button className="close-btn" onClick={resetCamera}>
              ✕
            </button>
          </div>

          <div className="meta-grid">
            <div className="meta-card">
              <div className="meta-label">State</div>
              <div
                className="meta-value"
                style={{ color: STATE_COLOR[selected.state] }}
              >
                {selected.state.replace("_", " ")}
              </div>
            </div>
            <div className="meta-card">
              <div className="meta-label">Branch</div>
              <div className="meta-value">{selected.gitBranch ?? "—"}</div>
            </div>
            <div className="meta-card">
              <div className="meta-label">Tool Calls / Errors</div>
              <div className="meta-value">
                {selected.metrics.toolCalls} / {selected.metrics.errors}
              </div>
            </div>
            <div className="meta-card">
              <div className="meta-label">Control Mode</div>
              <div className="meta-value">{selected.controlMode}</div>
            </div>
          </div>

          {selectedChildren.length > 0 && (
            <div>
              <div
                style={{
                  fontSize: 11,
                  color: "#94a3b8",
                  fontWeight: 600,
                  marginBottom: 6,
                }}
              >
                SUB-AGENTS ({selectedChildren.length})
              </div>
              <div className="subagent-list">
                {selectedChildren.map((child) => (
                  <button
                    key={child.sessionId}
                    type="button"
                    className="subagent-chip"
                    onClick={() => selectSession(child.sessionId)}
                  >
                    <span
                      className="dot"
                      style={{ background: STATE_COLOR[child.state] }}
                    />
                    <span>{child.displayName}</span>
                    <span style={{ color: "#94a3b8" }}>
                      {child.state.replace("_", " ")}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 600 }}>
            RECENT ACTIVITY (REDACTED)
          </div>
          <div className="timeline">
            {[...selected.recentActivity].reverse().map((item, idx) => (
              <div className="timeline-item" key={idx}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontWeight: 600,
                    color: STATE_COLOR[item.state],
                  }}
                >
                  <span>{item.toolName ?? item.state}</span>
                  <span style={{ color: "#64748b", fontWeight: 400 }}>
                    {new Date(item.timestamp).toLocaleTimeString()}
                  </span>
                </div>
                {item.target && (
                  <div style={{ color: "#cbd5e1", marginTop: 2 }}>
                    {item.target}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="cmd-box">
            <input
              className="cmd-input"
              disabled
              placeholder={
                selected.controlMode === "readonly"
                  ? "Read-only desk (launch with `deskloft run` for input)"
                  : "Command plane lands in Phase 3 (PTY / tmux / RPC)"
              }
            />
          </div>
        </aside>
      )}
    </>
  );
}
