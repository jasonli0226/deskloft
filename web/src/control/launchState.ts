/** What the New agent dialog shows, what it starts with, and what follows a launch. */
import { AGENT_ACCENT, type AgentKind } from "../types.ts";
import type { ControlStatus } from "./controlApi.ts";

export type LaunchView =
  | "loading"
  | "control-off"
  | "needs-token"
  | "unreachable"
  | "no-tmux"
  | "no-agents"
  | "form";

type Ready = Extract<ControlStatus, { kind: "ready" }>;

export interface LaunchChoice {
  kind: AgentKind;
  folder: string;
}

/** `null` stands for a value that is missing or not usable. */
type Remembered = { [Field in keyof LaunchChoice]: LaunchChoice[Field] | null };

const AGENT_KEY = "deskloft.launchAgent";
const FOLDER_KEY = "deskloft.launchFolder";
/** The longest path that Linux accepts. */
const MAX_FOLDER_LENGTH = 4096;
/** Starts like the hub wants it, and has no control characters. */
const POSSIBLE_FOLDER = /^[/~][^\x00-\x1f\x7f]*$/;

export function launchView(status: ControlStatus | null): LaunchView {
  if (status === null) return "loading";
  if (status.kind === "off") return "control-off";
  if (status.kind === "unauthorized") return "needs-token";
  if (status.kind === "unreachable") return "unreachable";
  if (!status.tmux) return "no-tmux";
  return status.agents.length === 0 ? "no-agents" : "form";
}

/** The last launch, or else the first agent and the newest folder. Needs the `form` view. */
export function firstChoice(last: Remembered, { agents, recentFolders }: Ready): LaunchChoice {
  const isAvailable = last.kind !== null && agents.includes(last.kind);
  return {
    kind: isAvailable ? last.kind! : agents[0],
    folder: last.folder ?? recentFolders[0] ?? "",
  };
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    // Storage can be blocked; the dialog then starts without the last choice.
    return null;
  }
}

/** The values come from storage, so they can be anything. */
export function rememberedChoice(): Remembered {
  const kind = readStorage(AGENT_KEY);
  const folder = readStorage(FOLDER_KEY)?.trim() ?? "";
  const isKind = kind !== null && kind !== "custom" && Object.hasOwn(AGENT_ACCENT, kind);
  const isFolder = folder.length <= MAX_FOLDER_LENGTH && POSSIBLE_FOLDER.test(folder);
  return { kind: isKind ? (kind as AgentKind) : null, folder: isFolder ? folder : null };
}

export function rememberChoice({ kind, folder }: LaunchChoice): void {
  try {
    window.localStorage.setItem(AGENT_KEY, kind);
    window.localStorage.setItem(FOLDER_KEY, folder);
  } catch {
    // Storage can be blocked; the next dialog then starts without this choice.
  }
}

interface LaunchEnd {
  /** Whether the dialog is open when the agent has started. */
  isOpen: boolean;
  /** `Selection.selectionKey` at the start of the launch, and now. */
  before: string | null;
  now: string | null;
}

/**
 * `type` selects the new desk and gives its terminal the focus, `select` only selects it. What
 * the user chose or did meanwhile goes first.
 */
export function followUp({ isOpen, before, now }: LaunchEnd): "type" | "select" | "nothing" {
  if (now === null) return isOpen ? "type" : "select";
  return isOpen && now === before ? "type" : "nothing";
}
