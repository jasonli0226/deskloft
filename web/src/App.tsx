import { useEffect, useMemo, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { connectLabSocket, useLabStore } from "./store";
import { LoftScene } from "./scene/LoftScene";
import { AGENT_ACCENT, STATE_COLOR } from "./types";

export function App() {
  const sessionsMap = useLabStore((s) => s.sessions);
  const selectedSessionId = useLabStore((s) => s.selectedSessionId);
  const connected = useLabStore((s) => s.connected);
  const demoMode = useLabStore((s) => s.demoMode);
  const selectSession = useLabStore((s) => s.selectSession);

  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    const disconnect = connectLabSocket();
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const sessions = useMemo(
    () =>
      Object.values(sessionsMap).sort((a, b) =>
        a.sessionId.localeCompare(b.sessionId)
      ),
    [sessionsMap]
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
      sessions.filter(
        (s) => s.state !== "offline" && s.state !== "idle"
      ).length,
    [sessions]
  );

  const selected = selectedSessionId ? sessionsMap[selectedSessionId] : null;

  return (
    <>
      {/* Top Status Bar */}
      <div className="hud-bar">
        <div className="hud-pill">
          <span className="brand">DeskLoft</span>
          <span
            className="dot"
            style={{ background: connected ? "#22c55e" : "#ef4444" }}
          />
          <span>{connected ? "Connected" : "Reconnecting…"}</span>
          <span style={{ color: "#94a3b8" }}>|</span>
          <span>
            {workingCount} working · {sessions.length} desks
          </span>
          {demoMode && (
            <span
              style={{
                fontSize: 11,
                padding: "2px 7px",
                borderRadius: 999,
                background: "rgba(99, 102, 241, 0.25)",
                color: "#c7d2fe",
              }}
            >
              DEMO
            </span>
          )}
        </div>

        {urgentSessions.length > 0 && (
          <button
            className="alert-btn"
            onClick={() => selectSession(urgentSessions[0].sessionId)}
          >
            {urgentSessions.length === 1
              ? "1 agent needs attention →"
              : `${urgentSessions.length} agents need attention →`}
          </button>
        )}
      </div>

      {/* 3D Procedural Office Loft */}
      <Canvas
        shadows
        dpr={[1, 2]}
        frameloop={hidden ? "demand" : "always"}
        camera={{ position: [7.5, 6.8, 8.2], fov: 42 }}
      >
        <LoftScene
          sessions={sessions}
          selectedSessionId={selectedSessionId}
          onSelectSession={selectSession}
        />
      </Canvas>

      {/* Right-Side Desk Inspector Drawer */}
      {selected && (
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
            </div>
            <button
              className="close-btn"
              onClick={() => selectSession(null)}
            >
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
