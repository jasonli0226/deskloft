//! Follows one append-only session log and turns new lines into timed events.

use std::fs::File;
use std::io::{self, BufRead, BufReader};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use serde::de::DeserializeOwned;
use serde_json::Value;
use uuid::Uuid;

use crate::git;
use crate::model::{AgentEvent, AgentKind, EventKind, EventPayload};
use crate::redact::redact_event;
use crate::tail::JsonlTail;

/// Sessions quiet for longer than this are not picked up.
pub const RECENT: Duration = Duration::minutes(10);
/// How far back to read a session that was already going on.
const BACKFILL_BYTES: u64 = 256 * 1024;
const BACKFILL_EVENTS: usize = 30;
/// Nothing is logged while the model answers or a tool runs.
const HEARTBEAT: Duration = Duration::seconds(15);
const MAX_SILENCE: Duration = Duration::minutes(15);

pub type TimedEvent = (DateTime<Utc>, EventKind, EventPayload);

/// Agent-specific reading of log lines.
pub trait Translate {
    fn translate(&mut self, line: &str) -> Vec<TimedEvent>;

    /// Whether the agent is working, even if it logs nothing for a while.
    fn turn_active(&self) -> bool;

    /// Reports something that only shows as time passing without a new line.
    fn check_silence(&mut self, _now: DateTime<Utc>) -> Option<(EventKind, EventPayload)> {
        None
    }
}

/// Details that stay the same for the whole session.
pub struct Identity {
    pub session_id: String,
    pub host_id: String,
    pub agent_kind: AgentKind,
    pub display_name: Option<String>,
    pub parent_session_id: Option<String>,
    pub root: Option<PathBuf>,
    /// Time of the first log line. A resumed session keeps the time of its first start. `None`
    /// also for sessions that cannot be a launched agent, so they are never linked to one.
    pub started_at: Option<DateTime<Utc>>,
}

pub struct Follower<T> {
    tail: JsonlTail,
    translator: T,
    identity: Identity,
    backfilled: bool,
    last_line_at: DateTime<Utc>,
    last_event_at: DateTime<Utc>,
}

impl<T: Translate> Follower<T> {
    pub fn open(
        path: PathBuf,
        translator: T,
        identity: Identity,
        now: DateTime<Utc>,
    ) -> io::Result<Self> {
        Ok(Self {
            tail: JsonlTail::open(path, BACKFILL_BYTES)?,
            translator,
            identity,
            backfilled: false,
            last_line_at: now,
            last_event_at: now,
        })
    }

    pub fn poll(&mut self, now: DateTime<Utc>) -> Vec<AgentEvent> {
        let lines = self.tail.read_new().unwrap_or_else(|error| {
            tracing::debug!(%error, "cannot read session log");
            Vec::new()
        });
        if !lines.is_empty() {
            self.last_line_at = now;
        }
        let mut events: Vec<TimedEvent> =
            lines.iter().flat_map(|line| self.translator.translate(line)).collect();
        events.iter_mut().for_each(|(at, _, payload)| payload.logged_at = Some(*at));
        if std::mem::replace(&mut self.backfilled, true) {
            // Use arrival time, so clock differences cannot make live activity look old.
            events.iter_mut().for_each(|(at, _, _)| *at = now);
        } else if events.len() > BACKFILL_EVENTS {
            events.drain(..events.len() - BACKFILL_EVENTS);
        }
        if let Some((kind, payload)) = self.translator.check_silence(now) {
            events.push((now, kind, payload));
        }
        if events.is_empty() && self.needs_heartbeat(now) {
            // Without a state, this only refreshes the time of the last event.
            events.push((now, EventKind::StateChange, EventPayload::default()));
        }
        if !events.is_empty() {
            self.last_event_at = now;
        }
        events.into_iter().map(|event| self.finish(event)).collect()
    }

    fn needs_heartbeat(&self, now: DateTime<Utc>) -> bool {
        self.translator.turn_active()
            && now - self.last_line_at < MAX_SILENCE
            && now - self.last_event_at >= HEARTBEAT
    }

    fn finish(&self, (timestamp, kind, payload): TimedEvent) -> AgentEvent {
        let Identity { session_id, host_id, agent_kind, display_name, parent_session_id, root, .. } =
            &self.identity;
        let target = payload.target.map(|target| {
            let relative = root.as_ref().and_then(|root| Path::new(&target).strip_prefix(root).ok());
            relative.map(|path| path.display().to_string()).unwrap_or(target)
        });
        let folder = root.as_ref().map(|root| root.display().to_string());
        redact_event(&AgentEvent {
            event_id: Uuid::new_v4().to_string(),
            session_id: session_id.clone(),
            host_id: host_id.clone(),
            agent_kind: *agent_kind,
            timestamp,
            kind,
            payload: EventPayload {
                target,
                display_name: display_name.clone(),
                parent_session_id: parent_session_id.clone(),
                workspace_path: folder.clone(),
                session_folder: folder,
                git_branch: root.as_deref().and_then(git::branch),
                session_started_at: self.identity.started_at,
                ..payload
            },
        })
    }
}

/// The time in a log line, if it can be read. A bad one must not hide the rest of the line.
pub fn parse_time(value: &Value) -> Option<DateTime<Utc>> {
    value.as_str()?.parse().ok()
}

/// Reads the first line of a log. Returns `None` while it is still being written.
pub fn read_header<H: DeserializeOwned + Default>(path: &Path) -> io::Result<Option<H>> {
    let mut line = String::new();
    BufReader::new(File::open(path)?).read_line(&mut line)?;
    if !line.ends_with('\n') {
        return Ok(None);
    }
    Ok(Some(serde_json::from_str(&line).unwrap_or_default()))
}
