//! Codex adapter: follows the rollout logs in `~/.codex/sessions`, read-only.

mod call;
mod log;

use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::Value;

use self::log::Translator;
use crate::follow::{parse_time, read_header, Follower, Identity, RECENT};
use crate::model::{AgentEvent, AgentKind};
use crate::watch::{modified_since, Source};

/// Logs are grouped in one folder per day: `YYYY/MM/DD`.
const FOLDER_DEPTH: usize = 3;
/// `source` of `codex exec`.
const HEADLESS: &str = "exec";
const MEMORY_CONSOLIDATION: &str = "memory_consolidation";

pub struct CodexLogs {
    sessions_dir: PathBuf,
    host_id: String,
    /// `None` marks logs that are not shown.
    sessions: HashMap<PathBuf, Option<Follower<Translator>>>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Header {
    timestamp: Value,
    payload: Meta,
}

/// Details found only on the first line of a log.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Meta {
    id: String,
    cwd: Option<PathBuf>,
    source: Value,
    parent_thread_id: Option<String>,
    agent_nickname: Option<String>,
    agent_role: Option<String>,
}

/// `$CODEX_HOME/sessions`, or `~/.codex/sessions`.
pub fn sessions_dir() -> Option<PathBuf> {
    let home = match std::env::var_os("CODEX_HOME").filter(|home| !home.is_empty()) {
        Some(home) => PathBuf::from(home),
        None => PathBuf::from(std::env::var_os("HOME")?).join(".codex"),
    };
    Some(home.join("sessions"))
}

impl CodexLogs {
    pub fn new(sessions_dir: PathBuf, host_id: String) -> Self {
        Self { sessions_dir, host_id, sessions: HashMap::new() }
    }

    /// Resumed sessions keep writing to the folder of the day they started, so all are checked.
    fn discover(&mut self, now: DateTime<Utc>) {
        for path in rollouts(&self.sessions_dir) {
            if self.sessions.contains_key(&path) || !modified_since(&path, now - RECENT) {
                continue;
            }
            match read_header::<Header>(&path) {
                Ok(Some(header)) => match self.open(&path, header, now) {
                    Ok(session) => {
                        self.sessions.insert(path, session);
                    }
                    Err(error) => tracing::warn!(%error, "cannot open Codex session log"),
                },
                // The first line is still being written; try again on the next poll.
                Ok(None) => {}
                Err(error) => tracing::warn!(%error, "cannot read Codex session log"),
            }
        }
    }

    fn open(
        &self,
        path: &Path,
        header: Header,
        now: DateTime<Utc>,
    ) -> io::Result<Option<Follower<Translator>>> {
        let Header { timestamp, payload: meta } = header;
        if meta.is_background() {
            return Ok(None);
        }
        let parent = meta.parent();
        // Launched agents get no arguments, so they are never headless runs.
        let is_headless = meta.source == HEADLESS;
        let translator = Translator::new(parent.is_some());
        let display_name = parent.and_then(|_| meta.subagent_name());
        let parent_session_id = parent.map(|id| format!("codex:{id}"));
        let id = if meta.id.is_empty() {
            path.file_stem().unwrap_or_default().to_string_lossy().into_owned()
        } else {
            meta.id
        };
        let identity = Identity {
            session_id: format!("codex:{id}"),
            host_id: self.host_id.clone(),
            agent_kind: AgentKind::Codex,
            display_name,
            parent_session_id,
            root: meta.cwd,
            started_at: parse_time(&timestamp).filter(|_| !is_headless),
        };
        Follower::open(path.to_path_buf(), translator, identity, now).map(Some)
    }
}

impl Meta {
    /// Threads that Codex runs for itself, such as summarizing memories.
    fn is_background(&self) -> bool {
        !self.source["internal"].is_null() || self.source["subagent"] == MEMORY_CONSOLIDATION
    }

    /// Older versions only name the parent inside `source`.
    fn parent(&self) -> Option<&str> {
        let spawn = &self.source["subagent"]["thread_spawn"];
        self.parent_thread_id.as_deref().or_else(|| spawn["parent_thread_id"].as_str())
    }

    fn subagent_name(&self) -> Option<String> {
        let spawn = &self.source["subagent"]["thread_spawn"];
        let nickname = self.agent_nickname.as_deref().or_else(|| spawn["agent_nickname"].as_str());
        let role = self.agent_role.as_deref().or_else(|| spawn["agent_role"].as_str());
        match (nickname, role) {
            (Some(nickname), Some(role)) => Some(format!("{nickname} ({role})")),
            (name, role) => name.or(role).map(str::to_string),
        }
    }
}

fn rollouts(sessions_dir: &Path) -> Vec<PathBuf> {
    let mut paths = vec![sessions_dir.to_path_buf()];
    for _ in 0..=FOLDER_DEPTH {
        // Folders are missing when Codex is not installed; files are not folders.
        let folders = paths.iter().filter_map(|path| fs::read_dir(path).ok());
        paths = folders.flat_map(|entries| entries.flatten().map(|entry| entry.path())).collect();
    }
    paths.retain(|path| {
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        name.starts_with("rollout-") && name.ends_with(".jsonl")
    });
    paths
}

impl Source for CodexLogs {
    fn poll(&mut self, now: DateTime<Utc>) -> Vec<AgentEvent> {
        self.discover(now);
        self.sessions.values_mut().flatten().flat_map(|session| session.poll(now)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{ActivityState, AgentKind, EventKind};
    use crate::state::LabStore;
    use crate::terminal::tests::terminal;
    use crate::terminal::TerminalStatus;
    use chrono::Duration;
    use serde_json::{json, Value};
    use std::fs::{self, OpenOptions};
    use std::io::Write;

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let base = std::env::temp_dir().join(format!("deskloft-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(base.join("repo/.git")).unwrap();
            fs::write(base.join("repo/.git/HEAD"), "ref: refs/heads/main\n").unwrap();
            fs::create_dir_all(base.join("sessions/2026/01/01")).unwrap();
            Self(base)
        }

        fn write(&self, id: &str, kind: &str, payload: Value) {
            let path = self.0.join(format!("sessions/2026/01/01/rollout-2026-01-01T00-00-00-{id}.jsonl"));
            let mut file = OpenOptions::new().create(true).append(true).open(path).unwrap();
            let line = json!({"timestamp": Utc::now(), "type": kind, "payload": payload});
            writeln!(file, "{line}").unwrap();
        }

        fn start(&self, id: &str, extra: Value) {
            let mut meta = json!({"id": id, "cwd": self.0.join("repo"), "source": "cli"});
            meta.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            self.write(id, "session_meta", meta);
        }

        fn logs(&self) -> CodexLogs {
            CodexLogs::new(self.0.join("sessions"), "h1".into())
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn follows_recent_sessions() {
        let fixture = Fixture::new();
        fixture.start("u1", json!({}));
        let path = fixture.0.join("repo/src/a.rs").display().to_string();
        let patch = format!("*** Begin Patch\n*** Update File: {path}\n+hunter2\n");
        fixture.write("u1", "response_item",
            json!({"type": "custom_tool_call", "call_id": "a", "name": "apply_patch", "input": patch}));

        let mut logs = fixture.logs();
        let events = logs.poll(Utc::now());
        assert_eq!(events.len(), 2);
        let last = &events[1];
        assert_eq!(last.session_id, "codex:u1");
        assert_eq!(last.agent_kind, AgentKind::Codex);
        assert_eq!(last.payload.target.as_deref(), Some("src/a.rs"));
        assert_eq!(last.payload.git_branch.as_deref(), Some("main"));
        assert_eq!(last.payload.display_name, None);
        assert_eq!(last.payload.parent_session_id, None);
        assert!(!serde_json::to_string(&events).unwrap().contains("hunter2"));

        assert!(logs.poll(Utc::now()).is_empty());
        fixture.write("u1", "event_msg", json!({"type": "task_complete"}));
        assert_eq!(logs.poll(Utc::now())[0].kind, EventKind::StateChange);
        assert!(fixture.logs().poll(Utc::now() + Duration::hours(1)).is_empty());
    }

    #[test]
    fn reports_the_start_time() {
        let fixture = Fixture::new();
        let started = Utc::now() - Duration::hours(5);
        let path = fixture.0.join("sessions/2026/01/01/rollout-2026-01-01T00-00-00-u1.jsonl");
        let meta = json!({"id": "u1", "cwd": "/work", "source": "cli"});
        for (timestamp, expected) in [(json!(started), Some(started)), (json!("soon"), None)] {
            let header = json!({"timestamp": timestamp, "type": "session_meta", "payload": meta});
            fs::write(&path, format!("{header}\n")).unwrap();
            fixture.write("u1", "event_msg", json!({"type": "task_complete"}));
            let events = fixture.logs().poll(Utc::now());
            let last = events.last().unwrap();
            assert_eq!(last.session_id, "codex:u1");
            assert_eq!(last.payload.session_started_at, expected);
            assert_eq!(last.payload.workspace_path.as_deref(), Some("/work"));
        }
    }

    #[tokio::test]
    async fn headless_runs_neither_link_nor_compete() {
        let fixture = Fixture::new();
        let mut launched = terminal(TerminalStatus::Running, Some(42));
        launched.meta.agent_kind = AgentKind::Codex;
        launched.meta.workspace = fixture.0.join("repo").canonicalize().unwrap();
        launched.meta.launched_at = Utc::now() - Duration::seconds(10);
        let store = LabStore::with_lan(false, false);
        store.sync_terminals(std::slice::from_ref(&launched)).await;
        let mut logs = CodexLogs::new(fixture.0.join("sessions"), crate::hook::host_name());
        let launch_desk = format!("launch:{}", launched.meta.terminal_id);

        for (id, source, desk) in [("u1", "exec", &*launch_desk), ("u2", "cli", "codex:u2")] {
            fixture.start(id, json!({"source": source, "cwd": launched.meta.workspace}));
            fixture.write(id, "event_msg", json!({"type": "task_started"}));
            store.ingest_all(logs.poll(Utc::now())).await;
            let sessions = store.snapshot().await;
            let linked: Vec<_> = sessions.iter().filter(|s| s.terminal_id.is_some()).collect();
            assert_eq!(linked.len(), 1);
            assert_eq!(linked[0].session_id, desk);
        }
    }

    fn command(id: &str, cmd: &str, escalated: bool) -> Value {
        let permissions = if escalated { "require_escalated" } else { "use_default" };
        let arguments = json!({"cmd": cmd, "sandbox_permissions": permissions}).to_string();
        json!({"type": "function_call", "call_id": id, "name": "exec_command", "arguments": arguments})
    }

    fn output(id: &str, exit_code: i32) -> Value {
        json!({"type": "function_call_output", "call_id": id,
            "output": format!("Process exited with code {exit_code}\nOutput:\n")})
    }

    #[tokio::test]
    async fn parallel_calls_do_not_end_the_wait_for_an_approval() {
        const WAITING: ActivityState = ActivityState::WaitingApproval;
        let fixture = Fixture::new();
        let store = LabStore::with_lan(false, false);
        let mut logs = fixture.logs();
        fixture.start("u1", json!({}));
        for call in [
            command("a", "cargo test", false),
            command("b", "git push", true),
            command("c", "cargo build", false),
        ] {
            fixture.write("u1", "response_item", call);
        }
        store.ingest_all(logs.poll(Utc::now() + Duration::seconds(5))).await;
        let asked = store.snapshot().await.remove(0);
        assert_eq!((asked.state, asked.active_target.as_deref()), (WAITING, Some("git push")));

        let search = json!({"type": "web_search_call", "status": "completed"});
        for other in [output("a", 1), search, output("c", 0)] {
            fixture.write("u1", "response_item", other.clone());
            store.ingest_all(logs.poll(Utc::now())).await;
            let session = store.snapshot().await.remove(0);
            assert_eq!(session.state, WAITING, "{other}");
            assert_eq!(session.active_target.as_deref(), Some("git push"), "{other}");
            assert_eq!(session.approval, asked.approval, "the wait does not start again: {other}");
        }

        fixture.write("u1", "response_item", output("b", 0));
        store.ingest_all(logs.poll(Utc::now())).await;
        let answered = store.snapshot().await.remove(0);
        assert_eq!((answered.state, answered.approval), (ActivityState::Thinking, None));
    }

    #[tokio::test]
    async fn an_answered_approval_ends_while_another_call_runs() {
        for exit_code in [0, 1] {
            let fixture = Fixture::new();
            let store = LabStore::with_lan(false, false);
            let mut logs = fixture.logs();
            fixture.start("u1", json!({}));
            fixture.write("u1", "response_item", command("a", "cargo test", false));
            fixture.write("u1", "response_item", command("b", "git push", true));
            store.ingest_all(logs.poll(Utc::now() + Duration::seconds(5))).await;
            assert_eq!(store.snapshot().await[0].state, ActivityState::WaitingApproval);

            fixture.write("u1", "response_item", output("b", exit_code));
            store.ingest_all(logs.poll(Utc::now())).await;
            let session = store.snapshot().await.remove(0);
            assert_ne!(session.state, ActivityState::WaitingApproval, "{exit_code}");
            assert_eq!(session.approval, None);
            assert_eq!(session.active_target.as_deref(), Some("cargo test"));
            let durations: Vec<_> = session.recent_activity.iter()
                .filter(|item| item.state == ActivityState::Terminal)
                .map(|item| item.exit_code)
                .collect();
            assert_eq!(durations, [None, None], "the other call has not ended");
        }
    }

    #[test]
    fn links_subagents_to_their_parent() {
        let fixture = Fixture::new();
        fixture.start("new", json!({"parent_thread_id": "p1", "agent_nickname": "Atlas", "agent_role": "explorer"}));
        fixture.start("old", json!({"source": {"subagent": {"thread_spawn":
            {"parent_thread_id": "p1", "depth": 1, "agent_nickname": "Atlas", "agent_role": "explorer"}}}}));
        let events = fixture.logs().poll(Utc::now());
        assert_eq!(events.len(), 2);
        for event in events {
            assert_eq!(event.payload.parent_session_id.as_deref(), Some("codex:p1"));
            assert_eq!(event.payload.display_name.as_deref(), Some("Atlas (explorer)"));
        }
    }

    #[test]
    fn ignores_other_files_and_background_threads() {
        let fixture = Fixture::new();
        fixture.start("m1", json!({"source": {"internal": "memory_consolidation"}}));
        fixture.start("m2", json!({"source": {"subagent": "memory_consolidation"}}));
        fs::write(fixture.0.join("sessions/2026/01/01/notes.jsonl"), "{}\n").unwrap();
        assert!(fixture.logs().poll(Utc::now()).is_empty());
    }
}
