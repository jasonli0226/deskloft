import { useEffect, useState } from "react";
import { fetchHubHealth, type HubHealth } from "./hubHealth";

const REFRESH_MS = 10_000;

/** Asks the hub for its health while the page is connected. */
export function useHubHealth(connected: boolean): HubHealth | null {
  const [health, setHealth] = useState<HubHealth | null>(null);

  useEffect(() => {
    if (!connected) {
      setHealth(null);
      return;
    }
    let isCurrent = true;
    const refresh = async () => {
      const next = await fetchHubHealth();
      if (isCurrent) setHealth(next);
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => {
      isCurrent = false;
      window.clearInterval(timer);
    };
  }, [connected]);

  return health;
}
