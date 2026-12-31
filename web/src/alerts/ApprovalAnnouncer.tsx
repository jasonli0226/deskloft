import { useEffect, useRef, useState } from "react";
import type { AgentSession } from "../types";
import { announceApprovals } from "./approvalAnnouncements";

/** Tells screen readers about new approvals. Stays mounted, because they miss a new region. */
export function ApprovalAnnouncer({ approvals }: { approvals: AgentSession[] }) {
  const knownRef = useRef<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState({ id: 0, text: "" });

  useEffect(() => {
    const { text, known } = announceApprovals(approvals, knownRef.current);
    knownRef.current = known;
    if (text) setMessage((last) => ({ id: last.id + 1, text }));
    else if (approvals.length === 0) setMessage((last) => (last.text ? { ...last, text: "" } : last));
  }, [approvals]);

  return (
    <div className="visually-hidden" role="status">
      {/* A new element, so that the same text is read again. */}
      <p key={message.id}>{message.text}</p>
    </div>
  );
}
