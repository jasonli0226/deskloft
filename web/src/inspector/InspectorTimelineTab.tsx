import { useMemo, useState } from "react";
import { STATE_COLOR, type AgentSession } from "../types";
import {
  exportFilename,
  formatActivityJson,
  formatActivityMarkdown,
} from "./inspectorActions";
import { NO_ERROR_DETAILS, STATE_LABEL, formatRelativeTime } from "./inspectorData";
import {
  TIMELINE_FILTERS,
  buildTimelineGroups,
  countTimelineFilters,
  formatStepDuration,
  type TimelineFilter,
  type TimelineGroup,
} from "./inspectorTimeline";
import { downloadTextFile, useCopyFeedback } from "./useCopyFeedback";

export interface InspectorTimelineTabProps {
  session: AgentSession;
  nowMs: number;
  initialFilter: TimelineFilter;
}

export function InspectorTimelineTab({
  session,
  nowMs,
  initialFilter,
}: InspectorTimelineTabProps) {
  const [filter, setFilter] = useState<TimelineFilter>(initialFilter);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const { copiedKey, copy } = useCopyFeedback();

  const filterCounts = useMemo(
    () => countTimelineFilters(session.recentActivity),
    [session.recentActivity]
  );

  const groups = useMemo(
    () => buildTimelineGroups(session.recentActivity, filter),
    [session.recentActivity, filter]
  );

  const handleDownloadJson = () => {
    downloadTextFile(
      exportFilename(session),
      formatActivityJson(session),
      "application/json;charset=utf-8"
    );
  };

  return (
    <div className="inspector-stack">
      <div className="timeline-controls">
        <div
          className="filter-pill-row"
          role="group"
          aria-label="Filter timeline"
        >
          {TIMELINE_FILTERS.map((item) => {
            const count = filterCounts[item.id];
            const active = filter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                className={`filter-pill${active ? " active" : ""}`}
                onClick={() => setFilter(item.id)}
              >
                <span>{item.label}</span>
                <span className="filter-count">{count}</span>
              </button>
            );
          })}
        </div>

        <div className="timeline-export-row">
          <button
            type="button"
            className="mini-copy-btn"
            onClick={() => copy("export-md", formatActivityMarkdown(session))}
          >
            {copiedKey === "export-md" ? "Copied MD" : "Copy MD"}
          </button>
          <button
            type="button"
            className="mini-copy-btn"
            onClick={handleDownloadJson}
          >
            JSON
          </button>
        </div>
      </div>

      {groups.length === 0 ? (
        <div className="muted-empty">
          {session.recentActivity.length === 0
            ? "No recent activity recorded yet."
            : `No ${filter} entries in recent activity.`}
        </div>
      ) : (
        <div className="timeline">
          {groups.map((group) => (
            <TimelineGroupRow
              key={group.key}
              group={group}
              nowMs={nowMs}
              expanded={expandedKey === group.key}
              copiedKey={copiedKey}
              onCopy={copy}
              onToggle={() =>
                setExpandedKey((curr) =>
                  curr === group.key ? null : group.key
                )
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}

interface TimelineGroupRowProps {
  group: TimelineGroup;
  nowMs: number;
  expanded: boolean;
  copiedKey: string | null;
  onCopy: (key: string, text: string) => void;
  onToggle: () => void;
}

function TimelineGroupRow({
  group,
  nowMs,
  expanded,
  copiedKey,
  onCopy,
  onToggle,
}: TimelineGroupRowProps) {
  const duration = group.durationMs ?? group.stepDeltaMs;
  const copyValue = group.detail ?? group.target ?? null;
  const copyId = `tl:${group.key}`;

  return (
    <div className={`timeline-item${expanded ? " is-expanded" : ""}`}>
      <button
        type="button"
        className="timeline-item-trigger"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <div className="timeline-item-head">
          <span
            className="timeline-item-tool"
            style={{ color: STATE_COLOR[group.state] }}
          >
            <span
              className="dot"
              style={{ background: STATE_COLOR[group.state] }}
            />
            {group.toolName ?? STATE_LABEL[group.state]}
            {group.count > 1 && (
              <span className="target-count">×{group.count}</span>
            )}
          </span>

          <span className="timeline-item-right">
            {duration != null && (
              <span
                className="duration-pill"
                title={
                  group.durationMs != null
                    ? "Tool execution duration"
                    : "Elapsed time until next event"
                }
              >
                {formatStepDuration(duration)}
              </span>
            )}
            {group.exitCode != null && (
              <span
                className={`exit-pill ${
                  group.exitCode === 0 ? "exit-ok" : "exit-err"
                }`}
              >
                exit {group.exitCode}
              </span>
            )}
            <span className="timeline-item-time">
              {formatRelativeTime(group.timestamp, nowMs)} ·{" "}
              {formatClock(group.timestamp)}
            </span>
            <span className="row-chevron" aria-hidden="true">
              {expanded ? "▾" : "▸"}
            </span>
          </span>
        </div>

        {group.description && (
          <div className="timeline-item-desc">{group.description}</div>
        )}
        {group.target && (
          <div className="timeline-item-target">{group.target}</div>
        )}
      </button>

      {expanded && (
        <div className="detail-panel">
          {group.state === "error" && (
            <div className="detail-block">
              <div className="detail-panel-head">
                <span className="meta-label">Error</span>
                {group.errorMessage && (
                  <button
                    type="button"
                    className="mini-copy-btn"
                    onClick={() => onCopy(`${copyId}:error`, group.errorMessage!)}
                  >
                    {copiedKey === `${copyId}:error` ? "Copied" : "Copy"}
                  </button>
                )}
              </div>
              {group.errorMessage ? (
                <code className="detail-code detail-error">{group.errorMessage}</code>
              ) : (
                <div className="detail-desc">{NO_ERROR_DETAILS}</div>
              )}
            </div>
          )}

          {group.description && (
            <div className="detail-block">
              <span className="meta-label">Description</span>
              <div className="detail-desc">{group.description}</div>
            </div>
          )}

          {copyValue && (
            <div className="detail-block">
              <div className="detail-panel-head">
                <span className="meta-label">
                  {group.detail ? "Command / Detail" : "Target"}
                </span>
                <button
                  type="button"
                  className="mini-copy-btn"
                  onClick={() => onCopy(copyId, copyValue)}
                >
                  {copiedKey === copyId ? "Copied" : "Copy"}
                </button>
              </div>
              <code className="detail-code">{copyValue}</code>
              {group.detail && group.target && group.detail !== group.target && (
                <div className="detail-sub-target">
                  Summary: <code>{group.target}</code>
                </div>
              )}
            </div>
          )}

          <div className="detail-meta-grid">
            <div className="env-row">
              <span className="meta-label">Tool</span>
              <span className="env-value-wrap">{group.toolName ?? "—"}</span>
            </div>
            <div className="env-row">
              <span className="meta-label">State</span>
              <span className="env-value-wrap">{STATE_LABEL[group.state]}</span>
            </div>
            <div className="env-row">
              <span className="meta-label">Timestamp</span>
              <code className="env-value-wrap">{formatExact(group.timestamp)}</code>
            </div>
            <div className="env-row">
              <span className="meta-label">Duration</span>
              <span className="env-value-wrap">
                {group.durationMs != null
                  ? formatStepDuration(group.durationMs)
                  : group.stepDeltaMs != null
                    ? `${formatStepDuration(group.stepDeltaMs)} (step)`
                    : "—"}
              </span>
            </div>
            {group.exitCode != null && (
              <div className="env-row">
                <span className="meta-label">Exit Code</span>
                <code className="env-value-wrap">{group.exitCode}</code>
              </div>
            )}
          </div>

          {group.count > 1 && (
            <div className="detail-block">
              <span className="meta-label">
                Collapsed Occurrences ({group.count})
              </span>
              <div className="call-history-list">
                {group.entries.map((entry) => {
                  const dur = entry.durationMs ?? entry.stepDeltaMs;
                  return (
                    <div
                      className="call-history-row"
                      key={`${entry.index}-${entry.timestamp}`}
                    >
                      <div className="call-history-head">
                        <span className="timeline-item-time">
                          {formatClock(entry.timestamp)} (
                          {formatRelativeTime(entry.timestamp, nowMs)})
                        </span>
                        <span className="timeline-item-time">
                          {dur != null && (
                            <span className="duration-pill">
                              {formatStepDuration(dur)}
                            </span>
                          )}
                          {entry.exitCode != null && (
                            <span
                              className={`exit-pill ${
                                entry.exitCode === 0 ? "exit-ok" : "exit-err"
                              }`}
                            >
                              exit {entry.exitCode}
                            </span>
                          )}
                        </span>
                      </div>
                      {entry.description && (
                        <div className="detail-desc">{entry.description}</div>
                      )}
                      {entry.detail && entry.detail !== entry.target && (
                        <code className="detail-code">{entry.detail}</code>
                      )}
                      {entry.errorMessage && (
                        <code className="detail-code detail-error">
                          {entry.errorMessage}
                        </code>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function formatClock(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return new Date(ts).toLocaleTimeString();
}

function formatExact(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return `${new Date(ts).toLocaleString()} (${iso})`;
}
