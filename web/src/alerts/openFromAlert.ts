import { releaseKeys } from "../control/keyHold.ts";
import { leaveTerminal } from "../control/leaveTerminal.ts";
import { useLabStore } from "../store.ts";

/** Selects the agent of a notification that the user has clicked. */
export function openFromAlert(sessionId: string): void {
  const { selectedSessionId, selectSession } = useLabStore.getState();
  // Like a click in the page, which this is not. Otherwise the page would treat the terminal
  // as one that closed while the user was typing.
  releaseKeys();
  if (sessionId !== selectedSessionId) leaveTerminal();
  selectSession(sessionId);
}
