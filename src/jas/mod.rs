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
        let identity = Identity {
            session_id: format!("jas:{id}"),
            host_id: self.host_id.clone(),
            agent_kind: AgentKind::Jas,
            display_name: Some(display_name),
            parent_session_id: None,
            root: header.root,
            started_at: parse_time(&header.ts),
        };
        let translator = Translator::new(header.kind.as_deref() == Some("run"));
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

        let call = json!([{"type": "tool_use", "tool_use_id": "a", "name": "shell", "input": {}}]);
        fixture.write("assistant_message", now + Duration::seconds(20), json!({"content": call}));
        assert!(logs.poll(now + Duration::seconds(20)).is_empty());
        let waiting = logs.poll(now + Duration::seconds(22));
        assert_eq!(waiting[0].kind, EventKind::ApprovalRequested);
        // A crashed session must not look busy forever.
        assert!(logs.poll(now + Duration::hours(1)).is_empty());
    }
}
