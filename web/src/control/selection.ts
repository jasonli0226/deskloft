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
  /**
   * Changes when the camera has to look for the selection again: on a new choice, but not when
   * the link of the selected terminal moves, or when the selected session first gets one.
   */
  selectionKey: string | null;
}

type Sessions = Record<string, AgentSession>;

export function selectDesk(sessions: Sessions, sessionId: string | null): Selection {
  const terminalId = (sessionId && sessions[sessionId]?.terminalId) || null;
  return {
    selectedSessionId: sessionId,
    selectedTerminalId: terminalId,
    awaitedTerminalId: null,
    selectionKey: terminalId ?? sessionId,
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
function pick(selection: Selection): Selection {
  const { selectedSessionId, selectedTerminalId, awaitedTerminalId, selectionKey } = selection;
  return { selectedSessionId, selectedTerminalId, awaitedTerminalId, selectionKey };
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

  const currentTerminalId = sessions[currentId]?.terminalId;
  const terminalId = selection.selectedTerminalId ?? currentTerminalId ?? null;
  const holder = terminalId ? holderOf(sessions, terminalId, currentId, upserted) : null;
  if (holder) {
    return { ...pick(selection), selectedSessionId: holder, selectedTerminalId: terminalId };
  }
  const none = { selectedSessionId: null, selectedTerminalId: null, selectionKey: null };
  if (currentTerminalId) {
    // Another agent has resumed the session. Following it would send the user's next keys to that
    // agent. The hub gives the old terminal a desk of its own soon.
    return { ...none, awaitedTerminalId: awaitedTerminalId ?? terminalId };
  }
  if (msg.kind === "session_removed" && msg.session_id === currentId) {
    return { ...pick(selection), ...none };
  }
  return { ...pick(selection), selectedTerminalId: terminalId };
}
