/**
 * Client of the control API. Its token is not the hub token, and like that one it never goes
 * into a URL or a log.
 */
import { toHex } from "../auth.ts";
import { AGENT_ACCENT, type AgentKind } from "../types.ts";

export interface LaunchedTerminal {
  terminalId: string;
  attachCommand: string;
}

export type ControlStatus =
  | { kind: "off" }
  | { kind: "unauthorized" }
  | { kind: "unreachable" }
  | {
      kind: "ready";
      tmux: boolean;
      agents: AgentKind[];
      recentFolders: string[];
      /** Also those of ended agents. */
      terminals: LaunchedTerminal[];
    };

const TOKEN_KEY = "deskloft.controlToken";
const TERMINAL_PROTOCOL = "deskloft.terminal.v1";
const TOKEN_PROTOCOL_PREFIX = "deskloft.control.";
const UNREACHABLE_MESSAGE = "Could not reach DeskLoft hub";

/** Used when the browser blocks session storage. */
let memoryToken: string | null = null;
/** Whether storage may still hold an older token, because writing the last one failed. */
let isStorageStale = false;

export function loadControlToken(): string | null {
  if (isStorageStale) return memoryToken;
  try {
    return window.sessionStorage.getItem(TOKEN_KEY) || memoryToken;
  } catch {
    return memoryToken;
  }
}

/** An empty token removes the stored one. */
export function saveControlToken(token: string): void {
  memoryToken = token || null;
  try {
    if (token) window.sessionStorage.setItem(TOKEN_KEY, token);
    else window.sessionStorage.removeItem(TOKEN_KEY);
    isStorageStale = false;
  } catch {
    isStorageStale = true;
  }
}

/** Browsers cannot set headers on a WebSocket, so the token travels as a subprotocol. */
export function controlProtocols(token: string): string[] {
  return [TERMINAL_PROTOCOL, TOKEN_PROTOCOL_PREFIX + toHex(token)];
}

function authHeaders(): Record<string, string> {
  const token = loadControlToken();
  // A header cannot carry other characters, and the hub accepts no such token.
  const sendable = token !== null && /^[\x20-\x7e]+$/.test(token);
  return sendable ? { Authorization: `Bearer ${token}` } : {};
}

/** The body as an object; empty if it is not one. */
async function readBody(response: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const strings = (values: unknown[]) => values.filter((v): v is string => typeof v === "string");

const isAgentKind = (value: string): value is AgentKind => Object.hasOwn(AGENT_ACCENT, value);

function parseTerminal(value: unknown): LaunchedTerminal | null {
  if (typeof value !== "object" || value === null) return null;
  const { terminalId, attachCommand } = value as Record<string, unknown>;
  if (typeof terminalId !== "string" || !terminalId) return null;
  return typeof attachCommand === "string" ? { terminalId, attachCommand } : null;
}

function parseStatus(body: Record<string, unknown>): ControlStatus {
  const { tmux, agents, recentFolders, terminals } = body;
  if (
    typeof tmux !== "boolean" ||
    !Array.isArray(agents) ||
    !Array.isArray(recentFolders) ||
    !Array.isArray(terminals)
  ) {
    return { kind: "unreachable" };
  }
  return {
    kind: "ready",
    tmux,
    agents: strings(agents).filter(isAgentKind),
    recentFolders: strings(recentFolders),
    terminals: terminals.map(parseTerminal).filter((terminal) => terminal !== null),
  };
}

/** Asks even without a token, because only the hub knows whether control is on. */
export async function fetchControl(): Promise<ControlStatus> {
  try {
    const response = await fetch("/api/v1/control", { headers: authHeaders() });
    if (response.status === 404) return { kind: "off" };
    if (response.status === 401) return { kind: "unauthorized" };
    if (response.status !== 200) return { kind: "unreachable" };
    return parseStatus(await readBody(response));
  } catch {
    return { kind: "unreachable" };
  }
}

async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new Error(UNREACHABLE_MESSAGE);
  }
}

async function failure(response: Response, action: string): Promise<Error> {
  const { error } = await readBody(response);
  if (typeof error === "string" && error) return new Error(error);
  return new Error(`Could not ${action} (HTTP ${response.status})`);
}

export async function launchAgent(kind: AgentKind, folder: string): Promise<LaunchedTerminal> {
  const response = await send("/api/v1/terminals", {
    method: "POST",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ agentKind: kind, workspacePath: folder }),
  });
  if (!response.ok) throw await failure(response, "launch the agent");
  const launched = parseTerminal(await readBody(response));
  if (!launched) throw new Error("The hub sent an unexpected answer");
  return launched;
}

/** A terminal that is already gone counts as removed. */
export async function removeTerminal(terminalId: string): Promise<void> {
  const response = await send(`/api/v1/terminals/${encodeURIComponent(terminalId)}`, {
    method: "DELETE",
    headers: authHeaders(),
  });
  if (!response.ok && response.status !== 404) {
    throw await failure(response, "remove the terminal");
  }
}
