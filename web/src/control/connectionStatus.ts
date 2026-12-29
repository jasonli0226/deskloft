/** What the user reads about the connection of a terminal. */
import type { TerminalPhase } from "./terminalSocket.ts";

export interface Connection {
  /** The phase that the text is about. Attempts during an outage do not change it. */
  shown: TerminalPhase;
  closeCode?: number;
  /** Whether the last attempt failed, so that the user may want to connect now. */
  hasFailed: boolean;
  /** Whether that is possible, because no attempt runs. */
  canRetry: boolean;
}

const PHASE_TEXT: Record<TerminalPhase, string> = {
  connecting: "Connecting…",
  open: "Connected",
  reconnecting: "Reconnecting…",
  gone: "This terminal no longer exists.",
  unauthorized: "Token refused",
};
/** Close codes that tell the user more than the phase does. */
const REASONS: Record<number, string> = {
  1011: "The hub could not attach. Retrying…",
  4008: "Too slow. Reconnecting…",
  4009: "8 viewers already. Retrying…",
};

export const FIRST_CONNECTION: Connection = {
  shown: "connecting",
  hasFailed: false,
  canRetry: false,
};

export function afterPhase(
  last: Connection,
  phase: TerminalPhase,
  closeCode?: number
): Connection {
  if (phase === "connecting") {
    // A screen reader would announce each change of the text.
    const next = last.shown === "reconnecting" ? last : { ...last, shown: phase };
    return { ...next, canRetry: false };
  }
  const canRetry = phase === "reconnecting" || phase === "gone";
  return { shown: phase, closeCode, hasFailed: canRetry, canRetry };
}

export function describeConnection({ shown, closeCode }: Connection): string {
  const reason = closeCode === undefined ? undefined : REASONS[closeCode];
  return shown === "reconnecting" && reason ? reason : PHASE_TEXT[shown];
}
