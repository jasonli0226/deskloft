import type { AgentSession } from "../types.ts";
import { AGENT_KIND_LABEL, STATE_LABEL, formatPid } from "./inspectorData.ts";
import { formatStepDuration } from "./inspectorTimeline.ts";

const SAFE_SHELL_TOKEN = /^[A-Za-z0-9._/@:+-]+$/;

function shellQuote(value: string): string {
  if (SAFE_SHELL_TOKEN.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Formats a shell-safe `cd` command while preserving `~` expansion in bash/zsh.
 */
export function formatCdCommand(workspacePath: string): string | null {
  const trimmed = workspacePath.trim();
  if (!trimmed) return null;
  if (trimmed === "~") return "cd ~";
  if (trimmed.startsWith("~/")) {
    const rest = trimmed.slice(2);
    if (!rest) return "cd ~";
    return `cd ~/${shellQuote(rest)}`;
  }
  return `cd ${shellQuote(trimmed)}`;
}

/**
 * Builds the CLI resume command for supported top-level agent sessions.
 * Sub-agent sessions return null because they cannot be resumed standalone.
 */
export function buildResumeCommand(session: AgentSession): string | null {
  if (session.parentSessionId) return null;
  const id = session.sessionId.trim();
  // The desk of a launched agent that has not reported a session yet.
  if (!id || id.startsWith("launch:")) return null;

  if (session.agentKind === "claude-code") {
    if (id.includes(":")) return null;
    return `claude --resume ${shellQuote(id)}`;
  }
  if (session.agentKind === "codex") {
    return `codex resume ${shellQuote(id)}`;
  }
  return null;
}

export function formatActivityMarkdown(session: AgentSession): string {
  const lines: string[] = [
    `# ${session.displayName} (${AGENT_KIND_LABEL[session.agentKind]})`,
    "",
    `- State: **${STATE_LABEL[session.state]}**`,
    `- Workspace: \`${session.workspacePath}\``,
    `- Branch: \`${session.gitBranch ?? "—"}\``,
    `- Host: \`${session.hostId}\` · PID: \`${formatPid(session.pid)}\``,
    `- Session ID: \`${session.sessionId}\``,
    `- Metrics: Tool calls: ${session.metrics.toolCalls} · Errors: ${session.metrics.errors} · Sub-agents: ${session.metrics.activeSubagents}`,
    "",
    "## Recent Activity",
    "",
  ];

  if (session.recentActivity.length === 0) {
    lines.push("_No recent activity recorded._");
    return lines.join("\n");
  }

  for (let i = session.recentActivity.length - 1; i >= 0; i -= 1) {
    const item = session.recentActivity[i];
    const parts: string[] = [
      `\`${item.timestamp}\``,
      `**${item.toolName ?? STATE_LABEL[item.state]}**`,
      `(${STATE_LABEL[item.state]})`,
    ];
    if (item.target) parts.push(`\`${item.target}\``);
    if (item.durationMs != null) parts.push(formatStepDuration(item.durationMs));
    if (item.exitCode != null) parts.push(`exit ${item.exitCode}`);

    let line = `- ${parts.join(" · ")}`;
    if (item.description) line += ` — ${item.description}`;
    if (item.detail && item.detail !== item.target) {
      line += `\n  - Detail: \`${item.detail}\``;
    }
    if (item.errorMessage) line += `\n  - Error: ${item.errorMessage}`;
    lines.push(line);
  }

  return lines.join("\n");
}

export function formatActivityJson(
  session: AgentSession,
  exportedAt: string = new Date().toISOString()
): string {
  return JSON.stringify(
    {
      exportedAt,
      session: {
        sessionId: session.sessionId,
        displayName: session.displayName,
        agentKind: session.agentKind,
        state: session.state,
        workspacePath: session.workspacePath,
        gitBranch: session.gitBranch ?? null,
        hostId: session.hostId,
        pid: session.pid ?? null,
        controlMode: session.controlMode,
        parentSessionId: session.parentSessionId ?? null,
        startedAt: session.startedAt,
        lastEventAt: session.lastEventAt,
        metrics: session.metrics,
      },
      recentActivity: session.recentActivity,
    },
    null,
    2
  );
}

export function exportFilename(session: AgentSession): string {
  const slug = session.displayName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${slug || "agent"}-activity.json`;
}
