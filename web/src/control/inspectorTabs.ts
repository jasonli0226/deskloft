/** Which tab the Inspector shows, and whether it is expanded. */
import type { AgentSession } from "../types.ts";
import { isLaunchDesk } from "./terminalLinks.ts";

type SectionTab = "overview" | "timeline" | "subagents";
export type InspectorTab = SectionTab | "control";

type Tabbed = Pick<AgentSession, "sessionId" | "terminalId">;

export interface TabState {
  /** See `Selection.selectionKey`. */
  selectionKey: string | null;
  /** The tab of sessions without a terminal. */
  section: SectionTab;
  /** Whether sessions with a terminal show that instead. */
  control: boolean;
  expanded: boolean;
}

/** `isAwaited` tells whether the user has just launched the agent and waits for its terminal. */
export function firstTabs(
  selectionKey: string | null,
  session: Tabbed,
  isAwaited = false
): TabState {
  const control = isAwaited || isLaunchDesk(session.sessionId);
  return { selectionKey, section: "overview", control, expanded: false };
}

/** Changes nothing when only the session behind the selected desk changes. */
export function followTabs(
  tabs: TabState,
  selectionKey: string | null,
  session: Tabbed,
  isAwaited = false
): TabState {
  if (tabs.selectionKey === selectionKey) return tabs;
  const control = tabs.control || isAwaited || isLaunchDesk(session.sessionId);
  return { ...tabs, selectionKey, control, expanded: false };
}

export function chooseTab(tabs: TabState, tab: InspectorTab): TabState {
  if (tab === "control") return { ...tabs, control: true };
  return { ...tabs, section: tab, control: false, expanded: false };
}

export const toggleExpanded = (tabs: TabState): TabState => ({
  ...tabs,
  expanded: !tabs.expanded,
});

export function visibleTab(tabs: TabState, session: Tabbed, hasSubagents: boolean): InspectorTab {
  if (tabs.control && session.terminalId) return "control";
  return tabs.section === "subagents" && !hasSubagents ? "overview" : tabs.section;
}
