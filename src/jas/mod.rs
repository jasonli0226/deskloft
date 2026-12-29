//! jas adapter: follows the event logs in `~/.jas/sessions`, read-only.

mod log;

use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::PathBuf;

use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::Value;

use self::log::Translator;
use crate::follow::{parse_time, read_header, Follower, Identity, RECENT};
use crate::model::{AgentEvent, AgentKind};
use crate::watch::{modified_since, Source};

const EVENT_LOG: &str = "events.jsonl";

pub struct JasLogs {
    sessions_dir: PathBuf,
    host_id: String,
    sessions: HashMap<String, Follower<Translator>>,
}

/// Details found only on the first line of a log.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Header {
    root: Option<PathBuf>,
    profile: Option<String>,
    kind: Option<String>,
    ts: Value,
}

/// `$JAS_HOME/sessions`, or `~/.jas/sessions`.
pub fn sessions_dir() -> Option<PathBuf> {
    let home = match std::env::var_os("JAS_HOME").filter(|home| !home.is_empty()) {
        Some(home) => PathBuf::from(home),
        None => PathBuf::from(std::env::var_os("HOME")?).join(".jas"),
    };
    Some(home.join("sessions"))
}

impl JasLogs {
    pub fn new(sessions_dir: PathBuf, host_id: String) -> Self {
        Self { sessions_dir, host_id, sessions: HashMap::new() }
    }

    fn discover(&mut self, now: DateTime<Utc>) {
        // The directory is missing when jas is not installed.
        let Ok(entries) = fs::read_dir(&self.sessions_dir) else {
            return;
        };
        for entry in entries.flatten() {
            let id = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path().join(EVENT_LOG);
            if self.sessions.contains_key(&id) || !modified_since(&path, now - RECENT) {
                continue;
            }
            match self.open(&id, path, now) {
                Ok(Some(session)) => {
                    self.sessions.insert(id, session);
                }
                // The first line is still being written; try again on the next poll.
                Ok(None) => {}
                Err(error) => tracing::warn!(%error, "cannot open jas event log"),
            }
        }
    }

    fn open(
        &self,
        id: &str,
        path: PathBuf,
        now: DateTime<Utc>,
    ) -> io::Result<Option<Follower<Translator>>> {
        let Some(header) = read_header::<Header>(&path)? else {
            return Ok(None);
        };
        let display_name = match header.profile.as_deref() {
            None | Some("" | "default") => "jas".to_string(),
            Some(profile) => format!("jas ({profile})"),
        };
        // Launched agents get no arguments, so they are never headless runs.
        let is_headless = header.kind.as_deref() == Some("run");
        let identity = Identity {
            session_id: format!("jas:{id}"),
            host_id: self.host_id.clone(),
            agent_kind: AgentKind::Jas,
            display_name: Some(display_name),
            parent_session_id: None,
            root: header.root,
            started_at: parse_time(&header.ts).filter(|_| !is_headless),
        };
        let translator = Translator::new(is_headless);
        Follower::open(path, translator, identity, now).map(Some)
    }
}

impl Source for JasLogs {
    fn poll(&mut self, now: DateTime<Utc>) -> Vec<AgentEvent> {
        self.discover(now);
        self.sessions.values_mut().flat_map(|session| session.poll(now)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AgentKind, EventKind};
    use crate::state::LabStore;
    use crate::terminal::tests::terminal;
    use crate::terminal::TerminalStatus;
    use chrono::Duration;
    use serde_json::json;
    use std::fs::{self, OpenOptions};
    use std::io::Write;

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let base = std::env::temp_dir().join(format!("deskloft-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(base.join("repo/.git")).unwrap();
            fs::write(base.join("repo/.git/HEAD"), "ref: refs/heads/main\n").unwrap();
            fs::create_dir_all(base.join("sessions/s1")).unwrap();
            Self(base)
        }

        fn write(&self, kind: &str, ts: DateTime<Utc>, extra: Value) {
            let mut value = json!({"type": kind, "ts": ts});
            value.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            let path = self.0.join("sessions/s1/events.jsonl");
            let mut file = OpenOptions::new().create(true).append(true).open(path).unwrap();
            writeln!(file, "{value}").unwrap();
        }

        fn start(&self, ts: DateTime<Utc>, profile: &str, kind: &str) {
            let root = self.0.join("repo").display().to_string();
            self.write("session_started", ts, json!({"root": root, "profile": profile, "kind": kind}));
        }

        fn logs(&self) -> JasLogs {
            JasLogs::new(self.0.join("sessions"), "h1".into())
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn reports_session_details_from_the_first_line() {
        let fixture = Fixture::new();
        let now = Utc::now();
        let earlier = now - Duration::seconds(60);
        fixture.start(earlier, "reviewer", "run");
        // Large enough that the first line is outside the backfill.
        for _ in 0..40 {
            fixture.write("tool_result", earlier, json!({"status": "ok", "output": "x".repeat(10_000)}));
        }
        let mut logs = fixture.logs();
        let events = logs.poll(now);
        assert!(!events.is_empty() && events.len() <= 30);
        let first = &events[0];
        assert_eq!(first.session_id, "jas:s1");
        assert_eq!(first.agent_kind, AgentKind::Jas);
        assert_eq!(first.timestamp, earlier);
        assert_eq!(first.payload.display_name.as_deref(), Some("jas (reviewer)"));
        assert_eq!(first.payload.git_branch.as_deref(), Some("main"));
        assert!(first.payload.workspace_path.as_deref().unwrap().ends_with("/repo"));
        assert!(logs.poll(now).is_empty());
    }

    #[test]
    fn reports_the_start_time() {
        let fixture = Fixture::new();
        let now = Utc::now();
        let started = now - Duration::hours(5);
        fixture.start(started, "default", "");
        fixture.write("session_resumed", now, json!({}));
        let events = fixture.logs().poll(now);
        assert_eq!(events.len(), 2);
        assert!(events.iter().all(|e| e.payload.session_started_at == Some(started)));

        // Without a time, the rest of the first line still counts.
        for ts in [json!("soon"), json!(null)] {
            let fixture = Fixture::new();
            fixture.write("session_started", now, json!({"root": "/work", "ts": ts}));
            fixture.write("turn_started", now, json!({}));
            let events = fixture.logs().poll(now);
            assert_eq!(events[0].payload.session_started_at, None);
            assert_eq!(events[0].payload.workspace_path.as_deref(), Some("/work"));
        }
    }

    #[tokio::test]
    async fn headless_runs_neither_link_nor_compete() {
        let fixture = Fixture::new();
        let mut launched = terminal(TerminalStatus::Running, Some(42));
        launched.meta.workspace = fixture.0.join("repo").canonicalize().unwrap();
        launched.meta.launched_at = Utc::now() - Duration::seconds(10);
        let store = LabStore::with_lan(false, false);
        store.sync_terminals(std::slice::from_ref(&launched)).await;
        let mut logs = JasLogs::new(fixture.0.join("sessions"), crate::hook::host_name());

        let now = Utc::now();
        launched_log(&fixture, "s1", now, "run");
        store.ingest_all(logs.poll(now)).await;
        assert_eq!(linked(&store).await, [format!("launch:{}", launched.meta.terminal_id)]);

        // The run goes on while the launched agent reports.
        launched_log(&fixture, "s2", now, "");
        fixture.write("turn_started", now, json!({}));
        store.ingest_all(logs.poll(now)).await;
        assert_eq!(linked(&store).await, ["jas:s2"]);
    }

    #[tokio::test]
    async fn an_agent_stopped_in_the_middle_of_a_turn_stays_away() {
        let fixture = Fixture::new();
        let mut launched = terminal(TerminalStatus::Running, Some(42));
        launched.meta.workspace = fixture.0.join("repo").canonicalize().unwrap();
        let store = LabStore::with_lan(false, false);
        store.sync_terminals(std::slice::from_ref(&launched)).await;
        let mut logs = JasLogs::new(fixture.0.join("sessions"), crate::hook::host_name());
        let now = Utc::now();
        launched_log(&fixture, "s1", now, "");
        fixture.write("turn_started", now, json!({}));
        let call = json!([{"type": "tool_use", "tool_use_id": "a", "name": "shell", "input": {}}]);
        fixture.write("assistant_message", now, json!({"content": call}));
        store.ingest_all(logs.poll(now)).await;
        assert_eq!(linked(&store).await, ["jas:s1"]);

        store.sync_terminals(&[]).await;

        // The log still has an open turn, which looks like a prompt and then like work.
        let guesses = [(0, None), (15, Some(EventKind::ApprovalRequested)), (60, Some(EventKind::StateChange))];
        for (seconds, guess) in guesses {
            let events = logs.poll(now + Duration::seconds(seconds));
            assert_eq!(events.first().map(|event| event.kind), guess);
            store.ingest_all(events).await;
            assert!(store.snapshot().await.is_empty(), "after {seconds} s");
        }

        // The user resumes the session. Then its heartbeats count again.
        let resumed = now + Duration::seconds(70);
        fixture.write("turn_started", resumed, json!({}));
        for seconds in [0, 20] {
            store.ingest_all(logs.poll(resumed + Duration::seconds(seconds))).await;
            let sessions = store.snapshot().await;
            assert_eq!(sessions.len(), 1);
            assert_eq!((&*sessions[0].session_id, &sessions[0].terminal_id), ("jas:s1", &None));
            assert_eq!(sessions[0].last_event_at, resumed + Duration::seconds(seconds));
        }
    }

    fn launched_log(fixture: &Fixture, id: &str, ts: DateTime<Utc>, kind: &str) {
        let folder = fixture.0.join("sessions").join(id);
        fs::create_dir_all(&folder).unwrap();
        let root = fixture.0.join("repo").canonicalize().unwrap();
        let line = json!({"type": "session_started", "ts": ts, "root": root, "kind": kind});
        fs::write(folder.join(EVENT_LOG), format!("{line}\n")).unwrap();
    }

    async fn linked(store: &LabStore) -> Vec<String> {
        let sessions = store.snapshot().await;
        sessions.into_iter().filter(|s| s.terminal_id.is_some()).map(|s| s.session_id).collect()
    }

    #[test]
    fn default_profile_is_not_named() {
        let fixture = Fixture::new();
        fixture.start(Utc::now(), "default", "");
        let events = fixture.logs().poll(Utc::now());
        assert_eq!(events[0].payload.display_name.as_deref(), Some("jas"));
    }

    #[test]
    fn skips_old_sessions() {
        let fixture = Fixture::new();
        fixture.start(Utc::now(), "default", "");
        assert!(fixture.logs().poll(Utc::now() + Duration::hours(1)).is_empty());
    }

    #[test]
    fn detects_prompts_and_sends_heartbeats_during_turns() {
        let fixture = Fixture::new();
        let now = Utc::now();
        fixture.start(now, "default", "");
        fixture.write("turn_started", now, json!({}));
        let mut logs = fixture.logs();
        assert_eq!(logs.poll(now).len(), 2);
        assert!(logs.poll(now + Duration::seconds(5)).is_empty());
        let beat = logs.poll(now + Duration::seconds(20));
        assert_eq!(beat[0].kind, EventKind::StateChange);
        assert_eq!(beat[0].payload.state, None);
        assert_eq!(beat[0].payload.logged_at, None);

        let call = json!([{"type": "tool_use", "tool_use_id": "a", "name": "shell", "input": {}}]);
        fixture.write("assistant_message", now + Duration::seconds(20), json!({"content": call}));
        assert!(logs.poll(now + Duration::seconds(20)).is_empty());
        let waiting = logs.poll(now + Duration::seconds(22));
        assert_eq!(waiting[0].kind, EventKind::ApprovalRequested);
        assert_eq!(waiting[0].payload.logged_at, None);
        // A live line is reported with the current time, but keeps its own.
        fixture.write("turn_ended", now, json!({}));
        let ended = logs.poll(now + Duration::seconds(23));
        assert_eq!(ended[0].timestamp, now + Duration::seconds(23));
        assert_eq!(ended[0].payload.logged_at, Some(now));
        // A crashed session must not look busy forever.
        assert!(logs.poll(now + Duration::hours(1)).is_empty());
    }
}
