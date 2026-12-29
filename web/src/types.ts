export type AgentKind =
  | "claude-code"
  | "codex"
  | "antigravity"
  | "pi-agent"
  | "custom";

export type ControlMode = "readonly" | "pty" | "tmux" | "rpc";

export type ActivityState =
  | "offline"
  | "idle"
  | "thinking"
  | "reading"
  | "coding"
  | "terminal"
  | "browsing"
  | "waiting_approval"
  | "error";

export interface SessionMetrics {
  toolCalls: number;
  errors: number;
  activeSubagents: number;
}

export interface ActivityLogItem {
  timestamp: string;
  state: ActivityState;
  toolName?: string;
  target?: string;
}

export interface AgentSession {
  sessionId: string;
  hostId: string;
  agentKind: AgentKind;
  displayName: string;
  controlMode: ControlMode;
  parentSessionId?: string;
  workspacePath: string;
  gitBranch?: string;
  pid?: number;
  state: ActivityState;
  activeTool?: string;
  activeTarget?: string;
  startedAt: string;
  lastEventAt: string;
  metrics: SessionMetrics;
  recentActivity: ActivityLogItem[];
}

export type ServerMessage =
  | { kind: "snapshot"; sessions: AgentSession[]; demo_mode: boolean }
  | { kind: "session_upsert"; session: AgentSession }
  | { kind: "session_removed"; session_id: string };

export const AGENT_ACCENT: Record<AgentKind, string> = {
  "claude-code": "#d97757",
  codex: "#10b981",
  antigravity: "#3b82f6",
  "pi-agent": "#a855f7",
  custom: "#14b8a6",
};

export const STATE_COLOR: Record<ActivityState, string> = {
  offline: "#475569",
  idle: "#64748b",
  thinking: "#8b5cf6",
  reading: "#06b6d4",
  coding: "#22c55e",
  terminal: "#f59e0b",
  browsing: "#38bdf8",
  waiting_approval: "#fbbf24",
  error: "#ef4444",
};
