/**
 * Which desk is selected. The selection belongs to the launched terminal behind the selected
 * desk, so it moves along when the hub links that terminal to another session.
 */
import type { AgentSession, ServerMessage } from "../types.ts";
import { isLaunchDesk } from "./terminalLinks.ts";

export interface Selection {
  selectedSessionId: string | null;
  /** Terminal the selection belongs to, kept while its link moves between sessions. */
  selectedTerminalId: string | null;
  /** Terminal to select once its desk arrives. */
  awaitedTerminalId: string | null;
}

type Sessions = Record<string, AgentSession>;

export function selectDesk(sessions: Sessions, sessionId: string | null): Selection {
  return {
    selectedSessionId: sessionId,
    selectedTerminalId: (sessionId && sessions[sessionId]?.terminalId) || null,
    awaitedTerminalId: null,
  };
}

export function selectTerminalDesk(
  sessions: Sessions,
  current: Selection,
  terminalId: string
): Selection {
  const holder = holderOf(sessions, terminalId, current.selectedSessionId);
  return holder ? selectDesk(sessions, holder) : { ...pick(current), awaitedTerminalId: terminalId };
}

/**
 * The desk of a terminal. Around a link change two sessions can name the same terminal: the
 * one just upserted is the newer link, and a reported session beats the launch desk.
 */
function holderOf(
  sessions: Sessions,
  terminalId: string,
  currentId: string | null,
  upserted?: AgentSession
): string | null {
  if (upserted?.terminalId === terminalId && !isLaunchDesk(upserted.sessionId)) {
    return upserted.sessionId;
  }
  const holders = Object.values(sessions)
    .filter((s) => s.terminalId === terminalId)
    .map((s) => s.sessionId);
  const reported = holders.filter((id) => !isLaunchDesk(id));
  const candidates = reported.length > 0 ? reported : holders;
  return candidates.find((id) => id === currentId) ?? candidates[0] ?? null;
}

/** Only the selection fields, as callers may pass a larger state object. */
function pick({ selectedSessionId, selectedTerminalId, awaitedTerminalId }: Selection): Selection {
  return { selectedSessionId, selectedTerminalId, awaitedTerminalId };
}

/** The selection after `msg` has turned the sessions into `sessions`. */
export function followSelection(
  selection: Selection,
  sessions: Sessions,
  msg: ServerMessage
): Selection {
  const upserted = msg.kind === "session_upsert" ? msg.session : undefined;
  const { selectedSessionId: currentId, awaitedTerminalId } = selection;

  if (awaitedTerminalId) {
    const arrived = holderOf(sessions, awaitedTerminalId, currentId, upserted);
    if (arrived) return selectDesk(sessions, arrived);
  }
  if (!currentId) return pick(selection);

  const terminalId = sessions[currentId]?.terminalId ?? selection.selectedTerminalId;
  const holder = terminalId ? holderOf(sessions, terminalId, currentId, upserted) : null;
  if (holder) {
    return { ...pick(selection), selectedSessionId: holder, selectedTerminalId: terminalId };
  }
  if (msg.kind === "session_removed" && msg.session_id === currentId) {
    return { ...pick(selection), selectedSessionId: null, selectedTerminalId: null };
  }
  return { ...pick(selection), selectedTerminalId: terminalId };
}

/**
 * Changes when the camera has to look for the selection again. A link that moves to another
 * session ID is not such a change.
 */
export function cameraSelectionKey(
  selection: Pick<Selection, "selectedSessionId" | "selectedTerminalId">
): string | null {
  return selection.selectedTerminalId ?? selection.selectedSessionId;
}
