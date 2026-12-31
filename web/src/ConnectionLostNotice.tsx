import { useEffect, useState } from "react";
import { formatDuration } from "./inspector/inspectorData.ts";
import { useLabStore } from "./store";

const TICK_MS = 1000;

/** Says how old the loft is while the hub cannot be reached. Shown even when the HUD is hidden. */
export function ConnectionLostNotice() {
  const lostAt = useLabStore((s) => s.lostAt);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (lostAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [lostAt]);

  if (lostAt === null) return null;
  return (
    <div className="connection-lost">
      <strong role="alert">Hub connection lost. Agents may need you without showing it here.</strong>
      <span>Last update {formatDuration(now - lostAt)} ago</span>
    </div>
  );
}
