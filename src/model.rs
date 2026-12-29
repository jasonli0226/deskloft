use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AgentKind {
    ClaudeCode,
    Codex,
    Antigravity,
    PiAgent,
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
    /// States that bypass minimum dwell debouncing so urgent alerts surface immediately.
    pub fn is_urgent(self) -> bool {
        matches!(self, Self::WaitingApproval | Self::Error | Self::Offline)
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
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSession {
    pub session_id: String,
    pub host_id: String,
    pub agent_kind: AgentKind,
    pub display_name: String,
    pub control_mode: ControlMode,
    pub parent_session_id: Option<String>,
    pub workspace_path: String,
    pub git_branch: Option<String>,
    pub pid: Option<u32>,
    pub state: ActivityState,
    pub active_tool: Option<String>,
    pub active_target: Option<String>,
    pub started_at: DateTime<Utc>,
    pub last_event_at: DateTime<Utc>,
    pub metrics: SessionMetrics,
    pub recent_activity: Vec<ActivityLogItem>,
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
    pub parent_session_id: Option<String>,
    pub workspace_path: Option<String>,
    pub git_branch: Option<String>,
    pub pid: Option<u32>,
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
}
