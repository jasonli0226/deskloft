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
use crate::tail::JsonlTail;
use crate::watch::{modified_since, Source};

const TRANSCRIPT: &str = ".system_generated/logs/transcript.jsonl";
/// Data folder of `agy`, the only Antigravity program that DeskLoft launches.
const CLI_FOLDER: &str = "antigravity-cli";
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
    /// Whether this can be a launched agent. Others report no start, so they are never linked.
    is_cli: bool,
    /// Time of the first step, if the transcript was read from its beginning.
    started_at: Option<DateTime<Utc>>,
    /// Summary details already sent to the hub, so late-arriving values trigger one refresh.
    reported_folder: Option<String>,
    reported_parent: Option<String>,
    backfilled: bool,
    last_step_at: DateTime<Utc>,
    /// Time of the last event sent, if any.
    last_event_at: Option<DateTime<Utc>>,
}

/// Names and data directories of the Antigravity app, CLI and IDE.
pub fn data_dirs() -> Vec<(&'static str, PathBuf)> {
    let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else {
        return Vec::new();
    };
    [
        ("Antigravity", "antigravity"),
        ("Antigravity CLI", CLI_FOLDER),
        ("Antigravity IDE", "antigravity-ide"),
    ]
    .into_iter()
    .map(|(name, folder)| (name, home.join(".gemini").join(folder)))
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

    fn discover(&mut self, now: DateTime<Utc>) {
        // The directory is missing when this Antigravity variant is not installed.
        let Ok(entries) = fs::read_dir(self.root.join("brain")) else {
            return;
        };
        let is_cli = self.root.ends_with(CLI_FOLDER);
        for entry in entries.flatten() {
            let id = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path().join(TRANSCRIPT);
            if self.conversations.contains_key(&id) || !modified_since(&path, now - RECENT) {
                continue;
            }
            match JsonlTail::open(path, BACKFILL_BYTES) {
                Ok(tail) => {
                    self.conversations.insert(id, Conversation::new(tail, is_cli, now));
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

impl Source for Watcher {
    fn poll(&mut self, now: DateTime<Utc>) -> Vec<AgentEvent> {
        self.discover(now);
        if self.conversations.is_empty() {
            return Vec::new();
        }
        self.refresh_summaries(now);

        let mut events = Vec::new();
        for (id, conversation) in &mut self.conversations {
            for (timestamp, kind, payload) in conversation.poll(now, self.summaries.get(id)) {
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
}

type TimedEvent = (DateTime<Utc>, EventKind, EventPayload);

impl Conversation {
    fn new(tail: JsonlTail, is_cli: bool, now: DateTime<Utc>) -> Self {
        Self {
            tail,
            translator: Translator::default(),
            workspace: None,
            is_cli,
            started_at: None,
            reported_folder: None,
            reported_parent: None,
            backfilled: false,
            last_step_at: now,
            last_event_at: None,
        }
    }

    /// `row` is missing until Antigravity has written the summary and it was read.
    fn poll(&mut self, now: DateTime<Utc>, row: Option<&Summary>) -> Vec<TimedEvent> {
        let summary = &row.cloned().unwrap_or_default();
        let mut events = self.read_steps(now, summary);
        if !std::mem::replace(&mut self.backfilled, true) && events.len() > BACKFILL_EVENTS {
            events.drain(..events.len() - BACKFILL_EVENTS);
        }
        // The parent and the folder must not wait for the next step of a quiet agent.
        let new_folder = summary.workspace.is_some() && summary.workspace != self.reported_folder;
        let new_parent = summary.parent_id.is_some() && summary.parent_id != self.reported_parent;
        let has_news = (new_folder || new_parent) && self.last_event_at.is_some();
        if events.is_empty() && (has_news || self.needs_heartbeat(now, summary)) {
            // Without a state, this only refreshes the time of the last event.
            events.push((now, EventKind::StateChange, self.describe(EventPayload::default(), summary)));
        }
        if !events.is_empty() {
            self.last_event_at = Some(now);
            if summary.workspace.is_some() {
                self.reported_folder = summary.workspace.clone();
            }
            if summary.parent_id.is_some() {
                self.reported_parent = summary.parent_id.clone();
            }
        }
        events
    }

    fn read_steps(&mut self, now: DateTime<Utc>, summary: &Summary) -> Vec<TimedEvent> {
        let at_start = self.tail.is_at_start();
        let lines = self.tail.read_new().unwrap_or_else(|error| {
            tracing::debug!(%error, "cannot read Antigravity transcript");
            Vec::new()
        });
        if let Some(first) = lines.first().filter(|_| at_start && self.is_cli) {
            self.started_at = serde_json::from_str::<Step>(first).ok().map(|step| step.created_at);
        }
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
            let logged_at = Some(step.created_at);
            for (kind, mut payload) in self.translator.translate(step) {
                payload.logged_at = logged_at;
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
        payload.session_started_at = self.started_at;
        // Not `workspace`, which follows the files that the agent touches.
        payload.session_folder = summary.workspace.clone();
        payload
    }
}

#[cfg(test)]
mod tests;
