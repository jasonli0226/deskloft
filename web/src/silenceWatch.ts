/** How often the hub sends a heartbeat. Must match `HEARTBEAT_INTERVAL` in `src/server.rs`. */
export const HEARTBEAT_INTERVAL_MS = 10_000;
const MISSED_HEARTBEATS = 3;
export const SILENCE_LIMIT_MS = MISSED_HEARTBEATS * HEARTBEAT_INTERVAL_MS;
/**
 * Browsers run the timers of a background tab as rarely as once a minute. A timer that is even
 * later than this was held up by a computer that slept or a page that was frozen.
 */
export const LONGEST_TIMER_DELAY_MS = 75_000;

export interface SilenceWatch {
  /** Waits for the whole limit again. */
  restart: () => void;
  stop: () => void;
}

/**
 * Calls `onSilent` once when `restart` was not called for `SILENCE_LIMIT_MS`. After sleep, frames
 * can still be queued behind the timer, so there is one more interval for them to arrive.
 */
export function watchSilence(onSilent: () => void): SilenceWatch {
  let timer: number | null = null;

  const stop = () => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  };
  const wait = (ms: number, mayExtend: boolean) => {
    stop();
    const dueAt = Date.now() + ms;
    timer = window.setTimeout(() => {
      timer = null;
      const sleptMeanwhile = Date.now() - dueAt > LONGEST_TIMER_DELAY_MS;
      if (mayExtend && sleptMeanwhile) wait(HEARTBEAT_INTERVAL_MS, false);
      else onSilent();
    }, ms);
  };

  return { restart: () => wait(SILENCE_LIMIT_MS, true), stop };
}
