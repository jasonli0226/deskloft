import { useRef, type KeyboardEvent } from "react";
import type { InspectorTab } from "../control/inspectorTabs";
import { tabForKey } from "./tabKeys";

export const TAB_PANEL_ID = "inspector-tab-panel";
export const tabId = (tab: InspectorTab) => `inspector-tab-${tab}`;

export interface TabItem {
  id: InspectorTab;
  label: string;
  count?: number;
}

interface InspectorTabListProps {
  tabs: TabItem[];
  activeTab: InspectorTab;
  onChoose: (tab: InspectorTab) => void;
}

/**
 * Arrow keys only move the focus, and Enter or Space opens the tab, because the Control tab
 * connects to a terminal.
 */
export function InspectorTabList({ tabs, activeTab, onChoose }: InspectorTabListProps) {
  const listRef = useRef<HTMLDivElement>(null);

  const onKeyDown = (event: KeyboardEvent) => {
    const buttons = [...(listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    const next = tabForKey(event.key, buttons.indexOf(event.target as HTMLElement), buttons.length);
    if (next === null) return;
    event.preventDefault();
    buttons[next].focus();
  };

  return (
    <div
      ref={listRef}
      className="inspector-tabs"
      role="tablist"
      aria-label="Inspector sections"
      onKeyDown={onKeyDown}
    >
      {tabs.map(({ id, label, count }) => (
        <button
          key={id}
          id={tabId(id)}
          type="button"
          role="tab"
          aria-selected={id === activeTab}
          aria-controls={TAB_PANEL_ID}
          tabIndex={id === activeTab ? 0 : -1}
          className={`inspector-tab${id === activeTab ? " active" : ""}`}
          onClick={() => onChoose(id)}
        >
          {label}
          {count !== undefined && <span className="tab-count">{count}</span>}
        </button>
      ))}
    </div>
  );
}
