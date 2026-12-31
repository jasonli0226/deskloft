import { useState, useSyncExternalStore } from "react";
import { useLabStore } from "../store";
import { isNarrowScreen } from "../narrowScreen";
import type { AgentSession } from "../types";
import {
  chooseTab,
  firstTabs,
  followTabs,
  toggleExpanded,
  visibleTab,
  type InspectorTab,
} from "./inspectorTabs";
import { useKeyHold } from "./keyHold";

/** Left and right of the expanded panel together. */
const WINDOW_MARGIN = 32;

function subscribeToResize(onChange: () => void) {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

/** The tab of the Inspector, and its width while the terminal is expanded. */
export function useInspectorTabs(session: AgentSession, hasSubagents: boolean, width: number) {
  const selectionKey = useLabStore((s) => s.selectionKey);
  const awaitedTerminalId = useKeyHold((s) => s.terminalId);
  const isAwaited = awaitedTerminalId !== null && awaitedTerminalId === session.terminalId;
  const [stored, setTabs] = useState(() => firstTabs(selectionKey, session, isAwaited));
  const tabs = followTabs(stored, selectionKey, session, isAwaited);
  // React repeats the render at once, so no other tab is shown in between.
  if (tabs !== stored) setTabs(tabs);

  const viewport = useSyncExternalStore(subscribeToResize, () => window.innerWidth);
  const fullWidth = viewport - WINDOW_MARGIN;
  const activeTab = visibleTab(tabs, session, hasSubagents);
  const canExpand = activeTab === "control" && fullWidth > width && !isNarrowScreen(viewport);
  const isExpanded = canExpand && tabs.expanded;

  return {
    activeTab,
    setTab: (tab: InspectorTab) => setTabs((current) => chooseTab(current, tab)),
    isExpanded,
    panelWidth: isExpanded ? fullWidth : width,
    /** `null` when the panel already fills the window. */
    toggleExpand: canExpand ? () => setTabs(toggleExpanded) : null,
  };
}
