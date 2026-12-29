//! jas adapter: follows the event logs in `~/.jas/sessions`, read-only.

mod log;

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use uuid::Uuid;

use self::log::{Line, Translator};
use crate::git;
use crate::model::{AgentEvent, AgentKind, EventKind, EventPayload};
use crate::redact::redact_event;
use crate::tail::JsonlTail;
use crate::watch::{modified_since, Source};

const EVENT_LOG: &str = "events.jsonl";
/// Sessions quiet for longer than this are not picked up.
const RECENT: Duration = Duration::minutes(10);
/// How far back to read a session that was already going on.
const BACKFILL_BYTES: u64 = 256 * 1024;
const BACKFILL_EVENTS: usize = 30;
/// Nothing is logged while the model answers or a tool runs.
const HEARTBEAT: Duration = Duration::seconds(15);
const MAX_SILENCE: Duration = Duration::minutes(15);

pub struct JasLogs {
    sessions_dir: PathBuf,
    host_id: String,
    sessions: HashMap<String, Session>,
}

struct Session {
    tail: JsonlTail,
    translator: Translator,
    display_name: String,
    root: Option<PathBuf>,
    backfilled: bool,
    last_line_at: DateTime<Utc>,
    last_event_at: DateTime<Utc>,
}

/// Details found only on the first line of a log.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Header {
    root: Option<PathBuf>,
    profile: Option<String>,
    kind: Option<String>,
}

type TimedEvent = (DateTime<Utc>, EventKind, EventPayload);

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
            match Session::open(path, now) {
                Ok(Some(session)) => {
                    self.sessions.insert(id, session);
                }
                // The first line is still being written; try again on the next poll.
                Ok(None) => {}
                Err(error) => tracing::warn!(%error, "cannot open jas event log"),
            }
        }
    }
}

impl Source for JasLogs {
    fn poll(&mut self, now: DateTime<Utc>) -> Vec<AgentEvent> {
        self.discover(now);
        let mut events = Vec::new();
        for (id, session) in &mut self.sessions {
            for (timestamp, kind, payload) in session.poll(now) {
                events.push(redact_event(&AgentEvent {
                    event_id: Uuid::new_v4().to_string(),
                    session_id: format!("jas:{id}"),
                    host_id: self.host_id.clone(),
                    agent_kind: AgentKind::Jas,
                    timestamp,
                    kind,
                    payload,
                }));
            }
        }
        events
    }
}

impl Session {
    fn open(path: PathBuf, now: DateTime<Utc>) -> io::Result<Option<Self>> {
        let Some(header) = read_header(&path)? else {
            return Ok(None);
        };
        let display_name = match header.profile.as_deref() {
            None | Some("" | "default") => "jas".to_string(),
            Some(profile) => format!("jas ({profile})"),
        };
        Ok(Some(Self {
            tail: JsonlTail::open(path, BACKFILL_BYTES)?,
            translator: Translator::new(header.kind.as_deref() == Some("run")),
            display_name,
            root: header.root,
            backfilled: false,
            last_line_at: now,
            last_event_at: now,
        }))
    }

    fn poll(&mut self, now: DateTime<Utc>) -> Vec<TimedEvent> {
        let lines = self.tail.read_new().unwrap_or_else(|error| {
            tracing::debug!(%error, "cannot read jas event log");
            Vec::new()
        });
        if !lines.is_empty() {
            self.last_line_at = now;
        }
        let mut events: Vec<TimedEvent> = lines
            .iter()
            .filter_map(|line| serde_json::from_str::<Line>(line).ok())
            .filter_map(|line| {
                let (kind, payload) = self.translator.translate(&line)?;
                Some((if self.backfilled { now } else { line.ts }, kind, payload))
            })
            .collect();
        if !std::mem::replace(&mut self.backfilled, true) && events.len() > BACKFILL_EVENTS {
            events.drain(..events.len() - BACKFILL_EVENTS);
        }
        if let Some((kind, payload)) = self.translator.check_approval(now) {
            events.push((now, kind, payload));
        }
        if events.is_empty() && self.needs_heartbeat(now) {
            // Without a state, this only refreshes the time of the last event.
            events.push((now, EventKind::StateChange, EventPayload::default()));
        }
        if !events.is_empty() {
            self.last_event_at = now;
        }
        events
            .into_iter()
            .map(|(at, kind, payload)| (at, kind, self.describe(payload)))
            .collect()
    }

    fn needs_heartbeat(&self, now: DateTime<Utc>) -> bool {
        self.translator.turn_active()
            && now - self.last_line_at < MAX_SILENCE
            && now - self.last_event_at >= HEARTBEAT
    }

    fn describe(&self, payload: EventPayload) -> EventPayload {
        EventPayload {
            display_name: Some(self.display_name.clone()),
            workspace_path: self.root.as_ref().map(|root| root.display().to_string()),
            git_branch: self.root.as_deref().and_then(git::branch),
            ..payload
        }
    }
}

/// Returns `None` while the first line is incomplete.
fn read_header(path: &Path) -> io::Result<Option<Header>> {
    let mut line = String::new();
    BufReader::new(File::open(path)?).read_line(&mut line)?;
    if !line.ends_with('\n') {
        return Ok(None);
    }
    Ok(Some(serde_json::from_str(&line).unwrap_or_default()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AgentKind, EventKind};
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
