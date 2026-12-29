import { useEffect, useRef, useState } from "react";
import { useLabStore } from "../store";
import {
  closeNotification,
  notificationsAllowed,
  playChime,
  requestNotifications,
  showNotification,
  unlockAudio,
} from "./alertEffects";
import { createAttentionTracker } from "./attention";
import { isSessionMuted } from "./mutedSessions";
import { openFromAlert } from "./openFromAlert";

const ALERTS_KEY = "deskloft.alerts";

function loadEnabled(): boolean {
  try {
    return window.localStorage.getItem(ALERTS_KEY) === "on";
  } catch {
    // Storage can be blocked; alerts then start off
    return false;
  }
}

function saveEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(ALERTS_KEY, enabled ? "on" : "off");
  } catch {
    // Storage can be blocked; the choice then lasts until reload
  }
}

/** Top-bar switch that also owns approval alerts while the page is open. */
export function AlertToggle() {
  const [enabled, setEnabled] = useState(loadEnabled);
  const [canNotify, setCanNotify] = useState(notificationsAllowed);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  useEffect(() => {
    const tracker = createAttentionTracker({
      onAlert: (session) => {
        if (!enabledRef.current) return;
        playChime();
        showNotification(session, openFromAlert);
      },
      onResolved: closeNotification,
      isMuted: isSessionMuted,
    });
    const unsubscribe = useLabStore.subscribe((state, previous) => {
      if (state.sessions !== previous.sessions) tracker.update(state.sessions);
    });
    return () => {
      unsubscribe();
      tracker.dispose();
    };
  }, []);

  // After a reload the saved choice is on, but sound still needs a gesture.
  useEffect(() => {
    if (!enabled) return;
    const unlock = () => void unlockAudio();
    window.addEventListener("pointerdown", unlock, { once: true });
    return () => window.removeEventListener("pointerdown", unlock);
  }, [enabled]);

  const toggle = async () => {
    const next = !enabled;
    setEnabled(next);
    saveEnabled(next);
    if (!next) return;
    await unlockAudio();
    playChime();
    setCanNotify(await requestNotifications());
  };

  const label = !enabled ? "Alerts off" : canNotify ? "Alerts on" : "Sound only";

  return (
    <div className="theme-switch">
      <button
        type="button"
        className={`theme-btn ${enabled ? "active" : ""}`}
        aria-pressed={enabled}
        title={
          enabled && !canNotify
            ? "Browser notifications are blocked or unavailable; only the chime will play"
            : "Chime and notify when an agent waits for approval"
        }
        onClick={() => void toggle()}
      >
        {label}
      </button>
    </div>
  );
}
