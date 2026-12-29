use std::time::Duration;

use chrono::Utc;
use uuid::Uuid;

use crate::model::{ActivityState, AgentEvent, AgentKind, ControlMode, EventKind, EventPayload};
use crate::state::LabStore;

struct DemoAgent {
    session_id: &'static str,
    host_id: &'static str,
    agent_kind: AgentKind,
    display_name: &'static str,
    workspace_path: &'static str,
    git_branch: &'static str,
    control_mode: ControlMode,
    script: &'static [(EventKind, Option<&'static str>, Option<&'static str>, Option<ActivityState>)],
}

const DEMO_AGENTS: &[DemoAgent] = &[
    DemoAgent {
        session_id: "demo-claude-1",
        host_id: "ubuntu-dev",
        agent_kind: AgentKind::ClaudeCode,
        display_name: "Claude Code",
        workspace_path: "~/projects/deskloft",
        git_branch: "feat/3d-loft",
        control_mode: ControlMode::Pty,
        script: &[
            (EventKind::ToolStart, Some("read_file"), Some("src/state.rs"), None),
            (EventKind::ToolStart, Some("edit_file"), Some("src/server.rs"), None),
            (EventKind::ToolStart, Some("run_command"), Some("cargo test"), None),
            (EventKind::ApprovalRequested, Some("bash"), Some("git push origin feat/3d-loft"), None),
            (EventKind::ToolStart, Some("edit_file"), Some("docs/design-spec.md"), None),
        ],
    },
    DemoAgent {
        session_id: "demo-codex-1",
        host_id: "macbook-pro",
        agent_kind: AgentKind::Codex,
        display_name: "Codex CLI",
        workspace_path: "~/projects/harness-forge",
        git_branch: "fix/bwrap-env",
        control_mode: ControlMode::Tmux,
        script: &[
            (EventKind::ToolStart, Some("grep"), Some("sandbox_runner"), None),
            (EventKind::ToolStart, Some("patch"), Some("runner/bwrap.py"), None),
            (EventKind::ToolStart, Some("bash"), Some("pytest tests/test_bwrap.py"), None),
            (EventKind::StateChange, None, Some("Idle between runs"), Some(ActivityState::Idle)),
        ],
    },
    DemoAgent {
        session_id: "demo-antigravity-1",
        host_id: "ubuntu-dev",
        agent_kind: AgentKind::Antigravity,
        display_name: "Antigravity",
        workspace_path: "~/projects/deskloft",
        git_branch: "feat/3d-loft",
        control_mode: ControlMode::Rpc,
        script: &[
            (EventKind::ToolStart, Some("search_web"), Some("three.js r3f instanced mesh"), None),
            (EventKind::ToolStart, Some("write_file"), Some("web/src/scene/LoftScene.tsx"), None),
            (EventKind::SubagentSpawn, Some("browser"), Some("Visual check on :5173"), None),
            (EventKind::ToolStart, Some("browser"), Some("Inspecting 3D canvas FPS"), None),
            (EventKind::SubagentEnd, None, None, None),
        ],
    },
    DemoAgent {
        session_id: "demo-pi-1",
        host_id: "macbook-pro",
        agent_kind: AgentKind::PiAgent,
        display_name: "Pi Agent",
        workspace_path: "~/projects/jas",
        git_branch: "refactor/stream",
        control_mode: ControlMode::Pty,
        script: &[
            (EventKind::ToolStart, Some("read_file"), Some("internal/loop.go"), None),
            (EventKind::ToolStart, Some("edit_file"), Some("internal/events.go"), None),
            (EventKind::Error, Some("bash"), Some("go test ./... (1 failed)"), None),
            (EventKind::ToolStart, Some("edit_file"), Some("internal/events_test.go"), None),
            (EventKind::ToolStart, Some("bash"), Some("go test ./... (PASS)"), None),
        ],
    },
];

/// Spawns a background simulator cycling realistic events across 4 heterogeneous agents.
pub fn spawn_demo_simulator(store: LabStore) {
    tokio::spawn(async move {
        // Seed initial desks immediately so the 3D loft populates on startup.
        for agent in DEMO_AGENTS {
            store
                .ingest(AgentEvent {
                    event_id: Uuid::new_v4().to_string(),
                    session_id: agent.session_id.to_string(),
                    host_id: agent.host_id.to_string(),
                    agent_kind: agent.agent_kind,
                    timestamp: Utc::now(),
                    kind: EventKind::SessionStart,
                    payload: EventPayload {
                        display_name: Some(agent.display_name.to_string()),
                        control_mode: Some(agent.control_mode),
                        workspace_path: Some(agent.workspace_path.to_string()),
                        git_branch: Some(agent.git_branch.to_string()),
                        ..Default::default()
                    },
                })
                .await;
        }

        let mut step: usize = 0;
        let mut ticker = tokio::time::interval(Duration::from_millis(2400));
        loop {
            ticker.tick().await;
            let agent = &DEMO_AGENTS[step % DEMO_AGENTS.len()];
            let script_idx = (step / DEMO_AGENTS.len()) % agent.script.len();
            let (kind, tool, target, explicit_state) = agent.script[script_idx];

            store
                .ingest(AgentEvent {
                    event_id: Uuid::new_v4().to_string(),
                    session_id: agent.session_id.to_string(),
                    host_id: agent.host_id.to_string(),
                    agent_kind: agent.agent_kind,
                    timestamp: Utc::now(),
                    kind,
                    payload: EventPayload {
                        state: explicit_state,
                        tool_name: tool.map(str::to_string),
                        target: target.map(str::to_string),
                        ..Default::default()
                    },
                })
                .await;

            step = step.wrapping_add(1);
        }
    });
}
