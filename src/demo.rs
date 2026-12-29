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
    script: &'static [(
        EventKind,
        Option<&'static str>,
        Option<&'static str>,
        Option<&'static str>,
        Option<&'static str>,
        Option<i64>,
        Option<ActivityState>,
    )],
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
            (EventKind::ToolStart, Some("Read"), Some("src/state.rs"), Some("lines 1-90"), None, None, None),
            (EventKind::ToolStart, Some("Edit"), Some("src/server.rs"), Some("Add DELETE /api/v1/sessions/:id"), None, None, None),
            (EventKind::ToolStart, Some("Bash"), Some("cargo test"), Some("Run Rust unit tests"), Some("cargo test --offline"), None, None),
            (EventKind::ToolEnd, Some("Bash"), Some("cargo test"), None, None, Some(0), None),
            (EventKind::ApprovalRequested, Some("Bash"), Some("git push"), Some("Push feature branch"), Some("git push origin feat/3d-loft"), None, None),
            (EventKind::ToolStart, Some("Edit"), Some("docs/design-spec.md"), None, None, None, None),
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
            (EventKind::ToolStart, Some("grep"), Some("sandbox_runner"), None, None, None, None),
            (EventKind::ToolStart, Some("apply_patch"), Some("runner/bwrap.py"), None, None, None, None),
            (EventKind::ToolStart, Some("exec_command"), Some("pytest"), Some("Verify sandbox isolation"), Some("pytest tests/test_bwrap.py -q"), None, None),
            (EventKind::ToolEnd, Some("exec_command"), Some("pytest"), None, None, Some(0), None),
            (EventKind::StateChange, None, Some("Idle between runs"), None, None, None, Some(ActivityState::Idle)),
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
            (EventKind::ToolStart, Some("search_web"), Some("three.js r3f instanced mesh"), None, None, None, None),
            (EventKind::ToolStart, Some("write_file"), Some("web/src/scene/LoftScene.tsx"), None, None, None, None),
            (EventKind::SubagentSpawn, Some("browser"), Some("Visual check on :5173"), Some("UI Verifier"), None, None, None),
            (EventKind::ToolStart, Some("browser"), Some("Inspecting 3D canvas FPS"), Some("Verify layout & frames"), None, None, None),
            (EventKind::SubagentEnd, None, None, None, None, None, None),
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
            (EventKind::ToolStart, Some("read_file"), Some("internal/loop.go"), Some("lines 40-120"), None, None, None),
            (EventKind::ToolStart, Some("edit_file"), Some("internal/events.go"), None, None, None, None),
            (EventKind::Error, Some("bash"), Some("go test"), Some("Run Go unit tests"), Some("go test ./..."), Some(1), None),
            (EventKind::ToolStart, Some("edit_file"), Some("internal/events_test.go"), None, None, None, None),
            (EventKind::ToolStart, Some("bash"), Some("go test"), Some("Re-run Go unit tests"), Some("go test ./..."), None, None),
            (EventKind::ToolEnd, Some("bash"), Some("go test"), None, None, Some(0), None),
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
            let (kind, tool, target, description, detail, exit_code, explicit_state) =
                agent.script[script_idx];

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
                        description: description.map(str::to_string),
                        detail: detail.map(str::to_string),
                        exit_code,
                        error_message: (kind == EventKind::Error)
                            .then(|| "--- FAIL: TestReplay: want 3 events, got 2".to_string()),
                        ..Default::default()
                    },
                })
                .await;

            step = step.wrapping_add(1);
        }
    });
}
