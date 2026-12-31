import { formatDuration, type ApprovalBannerModel } from "./inspectorData";

/** What the agent wants to do, how long it has waited, and where the user can answer. */
export function ApprovalDetails({
  approval,
  nowMs,
  onOpenControl,
}: {
  approval: ApprovalBannerModel;
  nowMs: number;
  /** `null` while the Control tab is open. */
  onOpenControl: (() => void) | null;
}) {
  const waitedMs = nowMs - Date.parse(approval.since);
  return (
    <>
      {approval.description && <div className="focus-banner-text">{approval.description}</div>}
      {approval.command && (
        <code className="detail-code focus-banner-command">{approval.command}</code>
      )}
      {approval.doubt && <div className="focus-banner-text">{approval.doubt}</div>}
      <div className="focus-banner-answer">
        {!Number.isNaN(waitedMs) && <span>Waiting for {formatDuration(waitedMs)}</span>}
        {approval.answerIn && <span>{approval.answerIn}</span>}
        {!approval.answerIn && onOpenControl && (
          <button type="button" className="mini-copy-btn" onClick={onOpenControl}>
            Answer in the Control tab
          </button>
        )}
      </div>
    </>
  );
}
