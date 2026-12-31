use serde_json::{json, Value};

use super::*;
use crate::model::{ActivityState, AgentKind, AgentSession, EventKind, EventPayload};
use crate::state::Dismissal;
use crate::terminal::tests::terminal;
use crate::terminal::TerminalStatus;

const PID: u32 = 4242;
const HOST: &str = "h1";

struct Fixture {
    /// Stands for `~/.claude`.
    root: PathBuf,
    folder: PathBuf,
    store: LabStore,
    watcher: Watcher,
    now: DateTime<Utc>,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("deskloft-{}", uuid::Uuid::new_v4()));
        let folder = root.join("sessions");
        fs::create_dir_all(&folder).unwrap();
        Self {
            watcher: Watcher::new(folder.clone(), HOST.into(), |pid| pid == PID),
            store: LabStore::with_lan(false, false),
            now: Utc::now(),
            root,
            folder,
        }
    }

    /// Writes the file of session `s1`, whose status changed `age` seconds ago.
    fn write(&self, status: &str, age: i64, extra: Value) {
        let mut file = json!({
            "pid": PID, "sessionId": "s1", "cwd": "/work", "kind": "interactive",
            "status": status, "messagingSocketPath": "/hunter2",
            "statusUpdatedAt": (self.now - Duration::seconds(age)).timestamp_millis(),
        });
        file.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        fs::write(self.folder.join("4242.json"), file.to_string()).unwrap();
    }

    async fn hook(&self, session_id: &str, kind: EventKind, age: i64, payload: EventPayload) {
        let event = AgentEvent {
            event_id: uuid::Uuid::new_v4().to_string(),
            session_id: session_id.into(),
            host_id: HOST.into(),
            agent_kind: AgentKind::ClaudeCode,
            timestamp: self.now - Duration::seconds(age),
            kind,
            payload,
        };
        self.store.ingest(event).await;
    }

    async fn poll(&mut self) -> Vec<AgentSession> {
        self.watcher.poll(&self.store, self.now).await;
        self.store.snapshot().await
    }

    /// Writes what Claude Code knows about sub-agent `a1` of session `s1`.
    fn write_subagent(&self, content: &str) {
        let folder = self.root.join("projects/-work/s1/subagents");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("agent-a1.meta.json"), content).unwrap();
    }

    async fn poll_task(&mut self, session_id: &str) -> Option<String> {
        let sessions = self.poll().await;
        sessions.into_iter().find(|s| s.session_id == session_id).unwrap().task_name
    }

    async fn poll_state(&mut self) -> Option<ActivityState> {
        self.poll().await.iter().find(|s| s.session_id == "s1").map(|s| s.state)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn tool(name: &str, id: &str) -> EventPayload {
    EventPayload {
        tool_name: Some(name.into()),
        tool_call_id: Some(id.into()),
        ..Default::default()
    }
}

fn state(state: ActivityState) -> EventPayload {
    EventPayload { state: Some(state), ..Default::default() }
}

#[tokio::test]
async fn a_restarted_hub_finds_running_sessions() {
    for (status, expected) in [
        ("waiting", ActivityState::WaitingApproval),
        ("busy", ActivityState::Thinking),
        ("idle", ActivityState::Idle),
    ] {
        let mut fixture = Fixture::new();
        // Older than any log that the other adapters would pick up.
        fixture.write(status, 3600, json!({"waitingFor": "permission prompt"}));
        let sessions = fixture.poll().await;
        assert_eq!(sessions.len(), 1, "{status}");
        let session = &sessions[0];
        assert_eq!(session.session_id, "s1");
        assert_eq!(session.agent_kind, AgentKind::ClaudeCode);
        assert_eq!(session.state, expected);
        assert_eq!(session.pid, Some(PID));
        assert_eq!(session.workspace_path, "/work");
        assert!(!serde_json::to_string(session).unwrap().contains("hunter2"));
    }
}

#[tokio::test]
async fn a_lost_permission_request_is_corrected_and_ends_with_the_answer() {
    let mut fixture = Fixture::new();
    fixture.hook("s1", EventKind::ToolStart, 11, tool("Bash", "a")).await;
    // A parallel call reports something after the prompt opened.
    fixture.hook("s1", EventKind::ToolStart, 9, tool("Bash", "b")).await;
    fixture.write("waiting", 10, json!({}));
    let sessions = fixture.poll().await;
    assert_eq!(sessions[0].state, ActivityState::WaitingApproval);
    assert_eq!(sessions[0].active_tool.as_deref(), Some("Bash"));

    // The user allowed a command that takes long, so no hook comes for a while.
    fixture.now += Duration::seconds(20);
    fixture.write("busy", 5, json!({}));
    assert_eq!(fixture.poll_state().await, Some(ActivityState::Thinking));
}

#[tokio::test]
async fn a_lost_stop_is_corrected() {
    let mut fixture = Fixture::new();
    fixture.hook("s1", EventKind::ToolStart, 20, tool("Bash", "a")).await;
    fixture.write("idle", 10, json!({}));
    assert_eq!(fixture.poll_state().await, Some(ActivityState::Idle));
}

#[tokio::test]
async fn hooks_come_first() {
    let mut fixture = Fixture::new();
    // The hook of this change may still be on its way.
    fixture.write("waiting", 1, json!({}));
    assert_eq!(fixture.poll_state().await, None);

    // Newer than the file.
    fixture.hook("s1", EventKind::ToolStart, 5, tool("Bash", "a")).await;
    fixture.write("idle", 10, json!({}));
    assert_eq!(fixture.poll_state().await, Some(ActivityState::Terminal));

    // Agrees with the file, but knows more.
    fixture.write("busy", 4, json!({}));
    assert_eq!(fixture.poll_state().await, Some(ActivityState::Terminal));

    let failed = EventPayload::default();
    fixture.hook("s1", EventKind::Error, 4, failed).await;
    fixture.write("idle", 3, json!({}));
    assert_eq!(fixture.poll_state().await, Some(ActivityState::Error));
}

#[tokio::test]
async fn a_prompt_of_a_sub_agent_stays_on_its_own_desk() {
    let mut fixture = Fixture::new();
    fixture.hook("s1", EventKind::StateChange, 20, state(ActivityState::Thinking)).await;
    let child = EventPayload { parent_session_id: Some("s1".into()), ..Default::default() };
    fixture.hook("s1:a1", EventKind::ApprovalRequested, 10, child).await;
    fixture.write("waiting", 10, json!({}));
    assert_eq!(fixture.poll_state().await, Some(ActivityState::Thinking));
}

#[tokio::test]
async fn a_dismissed_desk_returns_only_after_a_change() {
    let mut fixture = Fixture::new();
    fixture.write("idle", 60, json!({}));
    assert_eq!(fixture.poll_state().await, Some(ActivityState::Idle));
    assert_eq!(fixture.store.remove_session("s1").await, Dismissal::Removed);
    assert_eq!(fixture.poll_state().await, None);
    fixture.write("waiting", 5, json!({}));
    assert_eq!(fixture.poll_state().await, Some(ActivityState::WaitingApproval));
}

#[tokio::test]
async fn files_without_a_running_interactive_session_are_ignored() {
    for extra in [
        json!({"pid": PID + 1}),
        json!({"kind": "background"}),
        json!({"status": "something new"}),
        json!({"sessionId": ""}),
        json!({"cwd": null}),
    ] {
        let mut fixture = Fixture::new();
        fixture.write("waiting", 60, extra.clone());
        assert_eq!(fixture.poll().await, [], "{extra}");
    }
    let mut fixture = Fixture::new();
    fs::write(fixture.folder.join("4242.json"), "{").unwrap();
    assert_eq!(fixture.poll().await, []);
    fs::remove_dir_all(&fixture.folder).unwrap();
    assert_eq!(fixture.poll().await, []);
}

#[tokio::test]
async fn a_crashed_session_stays_offline() {
    let mut fixture = Fixture::new();
    fixture.watcher.is_running = |_| false;
    fixture.hook("s1", EventKind::SessionEnd, 20, EventPayload::default()).await;
    fixture.write("waiting", 10, json!({}));
    assert_eq!(fixture.poll_state().await, Some(ActivityState::Offline));
}

#[tokio::test]
async fn launched_agents_keep_their_one_desk() {
    let mut fixture = Fixture::new();
    let mut launched = terminal(TerminalStatus::Running, Some(PID));
    launched.meta.agent_kind = AgentKind::ClaudeCode;
    fixture.store.sync_terminals(std::slice::from_ref(&launched)).await;
    fixture.write("waiting", 60, json!({}));
    let sessions = fixture.poll().await;
    assert_eq!(sessions.len(), 1);
    assert!(sessions[0].terminal_id.is_some());
}

fn child() -> EventPayload {
    EventPayload { parent_session_id: Some("s1".into()), ..Default::default() }
}

#[tokio::test]
async fn a_session_shows_its_current_name() {
    let mut fixture = Fixture::new();
    fixture.hook("s1", EventKind::ToolStart, 1, tool("Bash", "a")).await;
    // The name does not wait for the hooks, unlike the status.
    fixture.write("busy", 1, json!({"name": "Fix login"}));
    assert_eq!(fixture.poll_task("s1").await.as_deref(), Some("Fix login"));

    fixture.write("busy", 1, json!({"name": "Fix logout"}));
    let mut updates = fixture.store.subscribe();
    assert_eq!(fixture.poll_task("s1").await.as_deref(), Some("Fix logout"));
    assert!(updates.try_recv().is_ok());
    fixture.poll().await;
    assert!(updates.try_recv().is_err(), "an unchanged name must not be sent again");

    // Claude Code replaces the file, so it can be missing or incomplete for a moment.
    fs::write(fixture.folder.join("4242.json"), "{").unwrap();
    assert_eq!(fixture.poll_task("s1").await.as_deref(), Some("Fix logout"));
    fixture.write("busy", 1, json!({}));
    assert_eq!(fixture.poll_task("s1").await, None);
}

#[tokio::test]
async fn a_name_of_another_type_does_not_hide_the_session() {
    let mut fixture = Fixture::new();
    fixture.write("waiting", 60, json!({"name": {"text": "x"}}));
    assert_eq!(fixture.poll_state().await, Some(ActivityState::WaitingApproval));
    assert_eq!(fixture.poll_task("s1").await, None);
}

#[tokio::test]
async fn a_sub_agent_shows_the_description_of_its_task() {
    let mut fixture = Fixture::new();
    fixture.hook("s1:a1", EventKind::SessionStart, 1, child()).await;
    assert_eq!(fixture.poll_task("s1:a1").await, None);
    for content in ["{", "{}", r#"{"description": 1}"#, r#"{"description": " "}"#] {
        fixture.write_subagent(content);
        assert_eq!(fixture.poll_task("s1:a1").await, None, "{content}");
    }
    fixture.write_subagent(r#"{"agentType": "Explore", "description": "Find the bug"}"#);
    assert_eq!(fixture.poll_task("s1:a1").await.as_deref(), Some("Find the bug"));
}

#[tokio::test]
async fn task_names_are_redacted_and_short() {
    let mut fixture = Fixture::new();
    fixture.hook("s1", EventKind::ToolStart, 1, tool("Bash", "a")).await;
    fixture.hook("s1:a1", EventKind::SessionStart, 1, child()).await;
    let long = "x".repeat(500);
    fixture.write("busy", 1, json!({"name": format!("Use API_TOKEN=hunter2 {long}")}));
    fixture.write_subagent(r#"{"description": "Use API_TOKEN=hunter2\nnow"}"#);
    let name = fixture.poll_task("s1").await.unwrap();
    assert!(name.starts_with("Use [REDACTED] x") && name.chars().count() <= 120, "{name}");
    assert_eq!(fixture.poll_task("s1:a1").await.as_deref(), Some("Use [REDACTED] now"));
}

#[tokio::test]
async fn ids_of_events_cannot_lead_to_other_files() {
    let mut fixture = Fixture::new();
    fixture.write_subagent(r#"{"description": "Find the bug"}"#);
    for id in ["s1:../subagents/agent-a1", "../-work/s1:a1", "s1:", ":a1"] {
        fixture.hook(id, EventKind::SessionStart, 1, child()).await;
        assert_eq!(fixture.poll_task(id).await, None, "{id}");
    }
}

#[tokio::test]
async fn sessions_of_other_hosts_get_no_name() {
    let mut fixture = Fixture::new();
    fixture.write("busy", 1, json!({"name": "Fix login"}));
    let event = AgentEvent {
        event_id: "e1".into(),
        session_id: "s1".into(),
        host_id: "h2".into(),
        agent_kind: AgentKind::ClaudeCode,
        timestamp: fixture.now,
        kind: EventKind::SessionStart,
        payload: EventPayload::default(),
    };
    fixture.store.ingest(event).await;
    assert_eq!(fixture.poll_task("s1").await, None);
}
