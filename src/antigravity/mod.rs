//! Antigravity adapter: follows local transcripts, so it needs no Antigravity settings.
//! Hooks are avoided on purpose: a `PreToolUse` hook that states no decision allows the tool.

mod index;
mod steps;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use uuid::Uuid;

use self::index::{load_summaries, Summary};
use self::steps::{Step, Translator};
use crate::git;
use crate::model::{AgentEvent, AgentKind, EventKind, EventPayload};
use crate::redact::redact_event;
use crate::state::LabStore;
use crate::tail::JsonlTail;

const POLL_INTERVAL: std::time::Duration = std::time::Duration::from_secs(1);
const TRANSCRIPT: &str = ".system_generated/logs/transcript.jsonl";
/// Conversations quiet for longer than this are not picked up.
const RECENT: Duration = Duration::minutes(10);
/// How far back to read a conversation that was already going on.
const BACKFILL_BYTES: u64 = 256 * 1024;
const BACKFILL_EVENTS: usize = 30;
const SUMMARY_REFRESH: Duration = Duration::seconds(10);
/// Steps are logged when they finish, so long ones need a sign of life in between.
const HEARTBEAT: Duration = Duration::seconds(15);
const MAX_SILENCE: Duration = Duration::minutes(15);

pub struct Watcher {
    root: PathBuf,
    host_id: String,
    conversations: HashMap<String, Conversation>,
    summaries: HashMap<String, Summary>,
    summaries_read_at: Option<DateTime<Utc>>,
}

struct Conversation {
    tail: JsonlTail,
    translator: Translator,
    workspace: Option<PathBuf>,
    backfilled: bool,
    last_step_at: DateTime<Utc>,
    /// Time of the last event sent, if any.
    last_event_at: Option<DateTime<Utc>>,
}

/// Forwards activity to the store until the process exits.
pub async fn watch(store: LabStore, root: PathBuf, host_id: String) {
    let mut watcher = Watcher::new(root, host_id);
    let mut interval = tokio::time::interval(POLL_INTERVAL);
    loop {
        interval.tick().await;
        let polled = tokio::task::spawn_blocking(move || {
            let events = watcher.poll(Utc::now());
            (watcher, events)
        })
        .await;
        let events = match polled {
            Ok((returned, events)) => {
                watcher = returned;
                events
            }
            Err(error) => {
                tracing::error!(%error, "Antigravity watcher stopped");
                return;
            }
        };
        for event in events {
            store.ingest(event).await;
        }
    }
}

/// Data directories of the Antigravity app, CLI and IDE.
pub fn data_dirs() -> Vec<PathBuf> {
    let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else {
        return Vec::new();
    };
    ["antigravity", "antigravity-cli", "antigravity-ide"]
        .iter()
        .map(|name| home.join(".gemini").join(name))
        .collect()
}

impl Watcher {
    /// `root` is Antigravity's data directory, usually `~/.gemini/antigravity`.
    pub fn new(root: PathBuf, host_id: String) -> Self {
        Self {
            root,
            host_id,
            conversations: HashMap::new(),
            summaries: HashMap::new(),
            summaries_read_at: None,
        }
    }

    /// Returns events for everything written since the last call.
    pub fn poll(&mut self, now: DateTime<Utc>) -> Vec<AgentEvent> {
        self.discover(now);
        if self.conversations.is_empty() {
            return Vec::new();
        }
        self.refresh_summaries(now);

        let mut events = Vec::new();
        for (id, conversation) in &mut self.conversations {
            let summary = self.summaries.get(id).cloned().unwrap_or_default();
            for (timestamp, kind, payload) in conversation.poll(now, &summary) {
                events.push(redact_event(&AgentEvent {
                    event_id: Uuid::new_v4().to_string(),
                    session_id: id.clone(),
                    host_id: self.host_id.clone(),
                    agent_kind: AgentKind::Antigravity,
                    timestamp,
                    kind,
                    payload,
                }));
            }
        }
        events
    }

    fn discover(&mut self, now: DateTime<Utc>) {
        // The directory is missing when this Antigravity variant is not installed.
        let Ok(entries) = fs::read_dir(self.root.join("brain")) else {
            return;
        };
        for entry in entries.flatten() {
            let id = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path().join(TRANSCRIPT);
            if self.conversations.contains_key(&id) || !modified_since(&path, now - RECENT) {
                continue;
            }
            match JsonlTail::open(path, BACKFILL_BYTES) {
                Ok(tail) => {
                    self.conversations.insert(id, Conversation::new(tail, now));
                }
                Err(error) => tracing::warn!(%error, "cannot open Antigravity transcript"),
            }
        }
    }

    fn refresh_summaries(&mut self, now: DateTime<Utc>) {
        if self.summaries_read_at.is_some_and(|at| now - at < SUMMARY_REFRESH) {
            return;
        }
        self.summaries_read_at = Some(now);
        match load_summaries(&self.root.join("conversation_summaries.db")) {
            Ok(summaries) => self.summaries = summaries,
            Err(error) => tracing::debug!(%error, "cannot read Antigravity summaries"),
        }
    }
}

type TimedEvent = (DateTime<Utc>, EventKind, EventPayload);

impl Conversation {
    fn new(tail: JsonlTail, now: DateTime<Utc>) -> Self {
        Self {
            tail,
            translator: Translator::default(),
            workspace: None,
            backfilled: false,
            last_step_at: now,
            last_event_at: None,
        }
    }

    fn poll(&mut self, now: DateTime<Utc>, summary: &Summary) -> Vec<TimedEvent> {
        let mut events = self.read_steps(now, summary);
        if !std::mem::replace(&mut self.backfilled, true) && events.len() > BACKFILL_EVENTS {
            events.drain(..events.len() - BACKFILL_EVENTS);
        }
        if events.is_empty() && self.needs_heartbeat(now, summary) {
            // Without a state, this only refreshes the time of the last event.
            events.push((now, EventKind::StateChange, self.describe(EventPayload::default(), summary)));
        }
        if !events.is_empty() {
            self.last_event_at = Some(now);
        }
        events
    }

    fn read_steps(&mut self, now: DateTime<Utc>, summary: &Summary) -> Vec<TimedEvent> {
        let lines = self.tail.read_new().unwrap_or_else(|error| {
            tracing::debug!(%error, "cannot read Antigravity transcript");
            Vec::new()
        });
        let mut events: Vec<TimedEvent> = Vec::new();
        for step in lines.iter().filter_map(|line| serde_json::from_str::<Step>(line).ok()) {
            self.last_step_at = now;
            if let Some(root) = step
                .tool_calls
                .iter()
                .filter_map(|call| git::repo_root(Path::new(&call.path()?)))
                .last()
            {
                self.workspace = Some(root);
            }
            // Logged times are not strictly ordered, so never step backwards.
            let previous = events.last().map(|(at, _, _)| *at);
            let timestamp = if self.backfilled {
                now
            } else {
                previous.map_or(step.created_at, |at| at.max(step.created_at))
            };
            for (kind, payload) in self.translator.translate(step) {
                events.push((timestamp, kind, self.describe(payload, summary)));
            }
        }
        events
    }

    fn needs_heartbeat(&self, now: DateTime<Utc>, summary: &Summary) -> bool {
        summary.running
            && now - self.last_step_at < MAX_SILENCE
            && self.last_event_at.is_some_and(|at| now - at >= HEARTBEAT)
    }

    /// Adds session details, and shortens paths inside the workspace.
    fn describe(&self, mut payload: EventPayload, summary: &Summary) -> EventPayload {
        let workspace = self
            .workspace
            .clone()
            .or_else(|| summary.workspace.as_ref().map(PathBuf::from));
        if let Some(root) = &workspace {
            payload.target = payload.target.map(|target| {
                match Path::new(&target).strip_prefix(root) {
                    Ok(relative) => relative.display().to_string(),
                    Err(_) => target,
                }
            });
            payload.git_branch = git::branch(root);
            payload.workspace_path = Some(root.display().to_string());
        }
        payload.display_name = summary.agent_name.clone();
        payload.parent_session_id = summary.parent_id.clone();
        payload
    }
}

fn modified_since(path: &Path, limit: DateTime<Utc>) -> bool {
    path.metadata()
        .and_then(|metadata| metadata.modified())
        .is_ok_and(|modified| DateTime::<Utc>::from(modified) >= limit)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{ActivityState, EventKind};
    use chrono::Duration;
    use std::fs::{self, OpenOptions};
    use std::io::Write;

    struct Fixture {
        root: PathBuf,
        repo: PathBuf,
    }

    impl Fixture {
        fn new() -> Self {
            let base = std::env::temp_dir().join(format!("deskloft-{}", uuid::Uuid::new_v4()));
            let fixture = Self { root: base.join("antigravity"), repo: base.join("repo") };
            fs::create_dir_all(fixture.root.join("brain")).unwrap();
            fs::create_dir_all(fixture.repo.join(".git")).unwrap();
            fs::write(fixture.repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
            fixture
        }

        fn write(&self, id: &str, kind: &str, extra: &str) {
            let dir = self.root.join("brain").join(id).join(".system_generated/logs");
            fs::create_dir_all(&dir).unwrap();
            let path = dir.join("transcript.jsonl");
            let mut file = OpenOptions::new().create(true).append(true).open(path).unwrap();
            writeln!(
                file,
                r#"{{"type":"{kind}","status":"DONE","created_at":"2026-01-01T00:00:00Z"{extra}}}"#
            )
            .unwrap();
        }

        fn read_call(&self) -> String {
            let path = self.repo.join("src/a.rs").display().to_string();
            format!(r#","tool_calls":[{{"name":"read_file","args":{{"Path":"{path}"}}}}]"#)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(self.root.parent().unwrap());
        }
    }

    #[test]
    fn reports_backfill_with_old_times_and_live_steps_with_current_time() {
        let fixture = Fixture::new();
        fixture.write("c1", "PLANNER_RESPONSE", &fixture.read_call());
        let mut watcher = Watcher::new(fixture.root.clone(), "h1".into());
        let now = Utc::now();

        let first = watcher.poll(now);
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].session_id, "c1");
        assert_eq!(first[0].host_id, "h1");
        assert!(first[0].timestamp < now);
        assert_eq!(first[0].payload.target.as_deref(), Some("src/a.rs"));
        assert_eq!(first[0].payload.git_branch.as_deref(), Some("main"));
        assert!(first[0].payload.workspace_path.as_deref().unwrap().ends_with("/repo"));

        assert!(watcher.poll(now).is_empty());
        fixture.write("c1", "GENERIC", "");
        let live = watcher.poll(now);
        assert_eq!(live[0].kind, EventKind::ToolEnd);
        assert_eq!(live[0].timestamp, now);
        assert!(live[0].payload.workspace_path.is_some());
    }

    #[test]
    fn skips_conversations_that_are_not_recent() {
        let fixture = Fixture::new();
        fixture.write("c1", "USER_INPUT", "");
        let mut watcher = Watcher::new(fixture.root.clone(), "h1".into());
        assert!(watcher.poll(Utc::now() + Duration::hours(1)).is_empty());
    }

    #[test]
    fn links_subagents_to_their_parent() {
        let fixture = Fixture::new();
        index::tests::create_database(
            &fixture.root.join("conversation_summaries.db"),
            "('c1', '', 'browser', 'p1', 0, '2026')",
        );
        fixture.write("c1", "USER_INPUT", "");
        let events = Watcher::new(fixture.root.clone(), "h1".into()).poll(Utc::now());
        assert_eq!(events[0].payload.parent_session_id.as_deref(), Some("p1"));
        assert_eq!(events[0].payload.display_name.as_deref(), Some("browser"));
    }

    #[test]
    fn sends_heartbeats_during_long_steps_only_while_running() {
        for (running, expected) in [(1, 1), (0, 0)] {
            let fixture = Fixture::new();
            index::tests::create_database(
                &fixture.root.join("conversation_summaries.db"),
                &format!("('c1', '', '', '', {running}, '2026')"),
            );
            fixture.write("c1", "USER_INPUT", "");
            let mut watcher = Watcher::new(fixture.root.clone(), "h1".into());
            let now = Utc::now();
            watcher.poll(now);
            assert!(watcher.poll(now + Duration::seconds(5)).is_empty());
            let beats = watcher.poll(now + Duration::seconds(20));
            assert_eq!(beats.len(), expected);
            if let Some(beat) = beats.first() {
                assert_eq!(beat.kind, EventKind::StateChange);
                assert_eq!(beat.payload.state, None::<ActivityState>);
            }
            // The running flag can be stale after a crash, so heartbeats stop eventually.
            assert!(watcher.poll(now + Duration::hours(1)).is_empty());
        }
    }
}
