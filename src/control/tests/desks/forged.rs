//! Launched agents that the hub follows through their logs never report over HTTP.

use chrono::{Duration, Utc};

use super::*;
use crate::model::{AgentEvent, EventKind, EventPayload};
use crate::terminal::Terminal;

const FOLLOWED: [AgentKind; 4] =
    [AgentKind::Codex, AgentKind::Jas, AgentKind::Antigravity, AgentKind::PiAgent];

/// The hub with the desk of one launched agent, whose session will be `real`.
async fn hub_with(kind: AgentKind, status: TerminalStatus) -> (Router, LabStore, Terminal) {
    let mut launched = terminal(status, (status == TerminalStatus::Running).then_some(42));
    launched.meta.agent_kind = kind;
    launched.meta.launched_at = Utc::now() - Duration::minutes(5);
    launched.meta.agent_session_id = (kind == AgentKind::PiAgent).then(|| "real".into());
    let terminals = idle_terminals();
    insert(&terminals, &launched).await;
    let (app, store) = hub(terminals.clone());
    store.sync_desks(&terminals).await;
    (app, store, launched)
}

/// What the hub reads from the log of the agent.
fn logged(launched: &Terminal, kind: EventKind) -> AgentEvent {
    let folder = launched.meta.workspace.to_str().unwrap().to_string();
    AgentEvent {
        event_id: Uuid::new_v4().to_string(),
        session_id: "real".into(),
        host_id: crate::hook::host_name(),
        agent_kind: launched.meta.agent_kind,
        timestamp: Utc::now(),
        kind,
        payload: EventPayload {
            tool_name: Some("Bash".into()),
            session_started_at: Some(launched.meta.launched_at + Duration::seconds(1)),
            session_folder: Some(folder),
            ..Default::default()
        },
    }
}

async fn post(app: &Router, kind: AgentKind, session_id: &str, parent: Option<&str>) {
    let event = json!({
        "eventId": Uuid::new_v4(),
        "sessionId": session_id,
        "hostId": crate::hook::host_name(),
        "agentKind": kind,
        "timestamp": Utc::now(),
        "type": "state_change",
        "payload": { "state": "thinking", "parentSessionId": parent },
    });
    let request = telemetry(Method::POST, "/api/v1/events", &event.to_string());
    assert_eq!(send(app, request).await.0, StatusCode::ACCEPTED);
}

#[tokio::test]
async fn telemetry_cannot_change_the_session_of_a_followed_agent() {
    for kind in FOLLOWED {
        let (app, store, launched) = hub_with(kind, TerminalStatus::Running).await;
        let waiting = store.ingest(logged(&launched, EventKind::ApprovalRequested)).await.unwrap();
        assert_eq!(waiting.terminal_id, Some(launched.meta.terminal_id.to_string()));
        assert_eq!(waiting.state, ActivityState::WaitingApproval);
        let before = store.snapshot().await;

        post(&app, kind, "real", None).await;
        post(&app, AgentKind::Custom, "real", None).await;
        post(&app, kind, "child", Some("real")).await;

        assert_eq!(store.snapshot().await, before, "{kind:?}");
        let next = store.ingest(logged(&launched, EventKind::ToolStart)).await.unwrap();
        assert_ne!(next.state, ActivityState::WaitingApproval, "{kind:?}");
    }
}

#[tokio::test]
async fn telemetry_cannot_change_the_launch_desk_of_a_followed_agent() {
    for kind in FOLLOWED {
        let (app, store, launched) = hub_with(kind, TerminalStatus::Running).await;
        let before = store.snapshot().await;

        post(&app, kind, &format!("launch:{}", launched.meta.terminal_id), None).await;

        assert_eq!(store.snapshot().await, before, "{kind:?}");
    }
}

/// The ID contains that of the terminal, which `/api/v1/state` shows.
#[tokio::test]
async fn telemetry_cannot_open_the_session_of_a_launched_pi_agent_first() {
    let (app, store, launched) = hub_with(AgentKind::PiAgent, TerminalStatus::Running).await;
    let before = store.snapshot().await;

    post(&app, AgentKind::PiAgent, "real", None).await;
    // As a sub-agent, it would never get its terminal.
    post(&app, AgentKind::PiAgent, "real", Some("other")).await;

    assert_eq!(store.snapshot().await, before);
    let linked = store.ingest(logged(&launched, EventKind::ToolStart)).await.unwrap();
    assert_eq!(linked.terminal_id, Some(launched.meta.terminal_id.to_string()));
}

#[tokio::test]
async fn telemetry_can_still_report_other_sessions() {
    for kind in FOLLOWED {
        let (app, store, launched) = hub_with(kind, TerminalStatus::Running).await;
        store.ingest(logged(&launched, EventKind::ToolStart)).await;

        post(&app, kind, "mine", None).await;

        let sessions = store.snapshot().await;
        assert!(sessions.iter().any(|session| session.session_id == "mine"), "{kind:?}");
    }
}
