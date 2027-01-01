export type AgentKind =
  | "claude-code"
  | "codex"
  | "antigravity"
  | "pi-agent"
  | "jas"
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
  description?: string;
  detail?: string;
  durationMs?: number;
  exitCode?: number;
  /** Short redacted reason of a failure. */
  errorMessage?: string;
}

/** A request that the user has not answered yet. */
export interface PendingApproval {
  since: string;
  description?: string;
  /** The whole redacted command. The hub leaves it out for other machines. */
  detail?: string;
  /** The agent has been silent for long, and the hub cannot check whether it still runs. */
  unconfirmed?: boolean;
}

export interface AgentSession {
  sessionId: string;
  hostId: string;
  agentKind: AgentKind;
  displayName: string;
  /** What the agent works on, if the hub knows it. */
  taskName?: string;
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
  /** The launched agent behind this desk. */
  terminalId?: string;
  terminalStatus?: "running" | "exited" | "lost";
  /** Only set in `waiting_approval`. */
  approval?: PendingApproval;
}

/** A message that changes the loft. */
export type LoftMessage =
  | { kind: "snapshot"; sessions: AgentSession[]; demo_mode: boolean }
  | { kind: "session_upsert"; session: AgentSession }
  | { kind: "session_removed"; session_id: string };

/** `heartbeat` only shows that the hub is still there. */
export type ServerMessage = LoftMessage | { kind: "heartbeat" };

export const AGENT_ACCENT: Record<AgentKind, string> = {
  "claude-code": "#f96b57",
  codex: "#2ec49c",
  antigravity: "#3b9eff",
  "pi-agent": "#9b6bff",
  jas: "#f06292",
  custom: "#f5a623",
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
