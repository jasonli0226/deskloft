use std::collections::VecDeque;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::calls::OpenCalls;
use crate::launch_key::KeyHash;
use crate::terminal::TerminalStatus;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AgentKind {
    ClaudeCode,
    Codex,
    Antigravity,
    PiAgent,
    Jas,
    Custom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ControlMode {
    Readonly,
    Pty,
    Tmux,
    Rpc,
}

impl Default for ControlMode {
    fn default() -> Self {
        Self::Readonly
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActivityState {
    Offline,
    Idle,
    Thinking,
    Reading,
    Coding,
    Terminal,
    Browsing,
    WaitingApproval,
    Error,
}

impl ActivityState {
    /// States that skip minimum dwell debouncing: urgent alerts, and explicit ends of work.
    pub fn bypasses_dwell(self) -> bool {
        matches!(
            self,
            Self::WaitingApproval | Self::Error | Self::Idle | Self::Offline
        )
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionMetrics {
    pub tool_calls: u64,
    pub errors: u64,
    pub active_subagents: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityLogItem {
    pub timestamp: DateTime<Utc>,
    pub state: ActivityState,
    pub tool_name: Option<String>,
    pub target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i64>,
    /// Short redacted reason of a failure; see `without_local_details`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
}

/// A request that the user has not answered yet. Its tool is `AgentSession::active_tool`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingApproval {
    pub since: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// The whole command, if the agent sends it; see `without_local_details`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// The agent has been silent for long and may be gone; see `unconfirmed.rs`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unconfirmed: bool,
}

impl PendingApproval {
    pub fn from_event(event: &AgentEvent) -> Self {
        Self {
            since: event.timestamp,
            description: event.payload.description.clone(),
            detail: event.payload.detail.clone(),
            unconfirmed: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSession {
    pub session_id: String,
    pub host_id: String,
    pub agent_kind: AgentKind,
    pub display_name: String,
    /// What the agent works on, if its own files tell. Only the hub sets this, never an event.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_name: Option<String>,
    pub control_mode: ControlMode,
    pub parent_session_id: Option<String>,
    pub workspace_path: String,
    pub git_branch: Option<String>,
    pub pid: Option<u32>,
    pub state: ActivityState,
    pub active_tool: Option<String>,
    pub active_target: Option<String>,
    pub started_at: DateTime<Utc>,
    /// As the client reported it, for display. Rules about time use `heard_at`.
    pub last_event_at: DateTime<Utc>,
    pub metrics: SessionMetrics,
    pub recent_activity: Vec<ActivityLogItem>,
    /// The launched agent behind this desk. Only the hub sets this, never an event.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal_id: Option<String>,
    /// Set together with `terminal_id`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal_status: Option<TerminalStatus>,
    /// What the agent waits for. Only set in `WaitingApproval`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval: Option<PendingApproval>,
    /// When the last event happened, by the clock of the hub; see `AgentEvent::heard_at`.
    #[serde(skip)]
    pub heard_at: DateTime<Utc>,
    /// State held back by the dwell window, applied once the window has passed.
    #[serde(skip)]
    pub pending_state: Option<ActivityState>,
    /// Counts dwell windows, so a timer can tell whether its own window is still open.
    #[serde(skip)]
    pub dwell_window: u64,
    /// Latest event IDs, used to drop redelivered events.
    #[serde(skip)]
    pub seen_event_ids: VecDeque<String>,
    /// Tool calls that have not ended, as far as the agent identifies its calls.
    #[serde(skip)]
    pub open_calls: OpenCalls,
    /// Start timestamp of the currently running tool, used to compute duration on completion.
    #[serde(skip)]
    pub active_tool_started_at: Option<DateTime<Utc>>,
    /// The start according to the agent's own log; `None` if unknown, or if the session ended.
    #[serde(skip)]
    pub session_started_at: Option<DateTime<Utc>>,
    /// See `EventPayload::session_folder`. `None` while it is not known.
    #[serde(skip)]
    pub session_folder: Option<String>,
    /// PID of the launched agent that left this session for another one.
    #[serde(skip)]
    pub replaced_in: Option<u32>,
}

impl AgentSession {
    /// Drops command previews and error messages, which must not leave the machine of the hub.
    pub fn without_local_details(mut self) -> Self {
        for item in &mut self.recent_activity {
            item.detail = None;
            item.error_message = None;
        }
        if let Some(approval) = &mut self.approval {
            approval.detail = None;
        }
        self
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EventKind {
    SessionStart,
    StateChange,
    ToolStart,
    ToolEnd,
    SubagentSpawn,
    SubagentEnd,
    ApprovalRequested,
    Error,
    SessionEnd,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventPayload {
    pub display_name: Option<String>,
    pub control_mode: Option<ControlMode>,
    pub state: Option<ActivityState>,
    pub tool_name: Option<String>,
    pub target: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub duration_ms: Option<u64>,
    #[serde(default)]
    pub exit_code: Option<i64>,
    #[serde(default)]
    pub error_message: Option<String>,
    /// The agent's ID of the tool call. With it, other calls do not end a wait for approval.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    /// Hash of the tool and its input. Finds the call of a request that has no call ID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_input_key: Option<String>,
    /// Every call so far has ended, also those that the user rejected.
    #[serde(default)]
    pub calls_settled: bool,
    pub parent_session_id: Option<String>,
    pub workspace_path: Option<String>,
    pub git_branch: Option<String>,
    pub pid: Option<u32>,
    /// When the agent started this session, from its own log. Outside clients cannot set it.
    #[serde(skip)]
    pub session_started_at: Option<DateTime<Utc>>,
    /// The folder the session was started in, from the agent's own data. Used to find its
    /// terminal; `workspace_path` can follow the files that the agent works on.
    #[serde(skip)]
    pub session_folder: Option<String>,
    /// Time in the log line behind this event. `None` for heartbeats and other guesses.
    #[serde(skip)]
    pub logged_at: Option<DateTime<Utc>>,
    /// The hash of the launch key that came with the event. Only the hub sets it.
    #[serde(skip)]
    pub launch_proof: Option<KeyHash>,
    /// Whether the event came over HTTP, not from a log that the hub reads. Only the hub sets it.
    #[serde(skip)]
    pub from_client: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentEvent {
    pub event_id: String,
    pub session_id: String,
    pub host_id: String,
    pub agent_kind: AgentKind,
    pub timestamp: DateTime<Utc>,
    #[serde(rename = "type")]
    pub kind: EventKind,
    #[serde(default)]
    pub payload: EventPayload,
}

impl AgentEvent {
    /// When the event happened, by the clock of the hub. The clock of an HTTP client can be
    /// wrong, so that is when the event came in. Logs that the hub reads are on its own machine.
    /// Their old events must keep their time, so that sessions that ended long ago expire.
    pub fn heard_at(&self) -> DateTime<Utc> {
        if self.payload.from_client { Utc::now() } else { self.timestamp }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ServerMessage {
    Snapshot {
        sessions: Vec<AgentSession>,
        demo_mode: bool,
    },
    SessionUpsert {
        session: AgentSession,
    },
    SessionRemoved {
        session_id: String,
    },
    /// Sent at a fixed interval, so that the page notices a connection that broke silently.
    Heartbeat,
}

impl ServerMessage {
    /// See `AgentSession::without_local_details`.
    pub fn without_local_details(self) -> Self {
        match self {
            Self::Snapshot { sessions, demo_mode } => Self::Snapshot {
                sessions: sessions.into_iter().map(AgentSession::without_local_details).collect(),
                demo_mode,
            },
            Self::SessionUpsert { session } => {
                Self::SessionUpsert { session: session.without_local_details() }
            }
            other @ (Self::SessionRemoved { .. } | Self::Heartbeat) => other,
        }
    }
}
