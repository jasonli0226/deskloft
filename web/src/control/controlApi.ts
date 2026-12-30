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
const MAY_HAVE_STARTED =
  "The agent may have started anyway. Look for its desk before you try again.";
/**
 * The only server error that means that nothing was started: tmux is missing, or the checks before
 * the launch took too long.
 */
const NOTHING_STARTED = 503;

/** How long the hub waits for one tmux call; see `TIME_LIMIT` in `src/terminal/mod.rs`. */
const HUB_TMUX_LIMIT_MS = 10_000;
/** For everything else that the hub and the browser do. */
const EXTRA_MS = 5_000;
/** The hub makes one tmux call for this; see `launch_options` there. */
export const CONTROL_LIMIT_MS = HUB_TMUX_LIMIT_MS + EXTRA_MS;
/**
 * `prepare_launch` makes one call. `start` may first wait for a `refresh` that is under way, which
 * takes up to two limits, and then starts the agent and does a refresh of its own.
 */
const LAUNCH_TMUX_LIMITS = 1 + 2 + 1 + 2;
export const LAUNCH_LIMIT_MS = LAUNCH_TMUX_LIMITS * HUB_TMUX_LIMIT_MS + EXTRA_MS;
/** `remove` may wait for a `refresh` that is under way (up to two limits), then ends the agent. */
const REMOVE_TMUX_LIMITS = 2 + 1;
export const REMOVE_LIMIT_MS = REMOVE_TMUX_LIMITS * HUB_TMUX_LIMIT_MS + EXTRA_MS;

/** The launch did not succeed as far as this page knows, but the agent may run. */
export class UncertainLaunchError extends Error {
  constructor(reason?: string) {
    super(reason ? `${reason.replace(/\.$/, "")}. ${MAY_HAVE_STARTED}` : MAY_HAVE_STARTED);
  }
}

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

/** Ends the requests of `work` that use the signal when the time is up, also in the body. */
async function withTimeLimit<T>(
  limitMs: number,
  work: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limitMs);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function askControl(signal: AbortSignal): Promise<ControlStatus> {
  const response = await fetch("/api/v1/control", { headers: authHeaders(), signal });
  if (response.status === 404) return { kind: "off" };
  if (response.status === 401) return { kind: "unauthorized" };
  if (response.status !== 200) return { kind: "unreachable" };
  return parseStatus(await readBody(response));
}

/** Asks even without a token, because only the hub knows whether control is on. */
export async function fetchControl(): Promise<ControlStatus> {
  try {
    return await withTimeLimit(CONTROL_LIMIT_MS, askControl);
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

/** Throws an `UncertainLaunchError` unless the hub has clearly refused the launch. */
export function launchAgent(kind: AgentKind, folder: string): Promise<LaunchedTerminal> {
  return withTimeLimit(LAUNCH_LIMIT_MS, async (signal) => {
    const request = {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ agentKind: kind, workspacePath: folder }),
      signal,
    };
    const response = await fetch("/api/v1/terminals", request).catch(() => {
      throw new UncertainLaunchError();
    });
    if (!response.ok) {
      const error = await failure(response, "launch the agent");
      // The hub also starts agents after its own time limit, and then answers with a 500.
      const isRefusal = response.status < 500 || response.status === NOTHING_STARTED;
      throw isRefusal ? error : new UncertainLaunchError(error.message);
    }
    const launched = parseTerminal(await readBody(response));
    if (!launched) throw new UncertainLaunchError();
    return launched;
  });
}

/** A terminal that is already gone counts as removed. */
export function removeTerminal(terminalId: string): Promise<void> {
  return withTimeLimit(REMOVE_LIMIT_MS, async (signal) => {
    const response = await send(`/api/v1/terminals/${encodeURIComponent(terminalId)}`, {
      method: "DELETE",
      headers: authHeaders(),
      signal,
    });
    if (!response.ok && response.status !== 404) {
      throw await failure(response, "remove the terminal");
    }
  });
}
