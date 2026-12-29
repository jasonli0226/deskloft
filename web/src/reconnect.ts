const BASE_DELAY_MS = 1500;
const MAX_DELAY_MS = 30_000;

/**
 * Wait before the next connection attempt: exponential with a cap, and up to half of it
 * random so that several open tabs do not all retry at the same moment.
 */
export function reconnectDelayMs(
  failedAttempts: number,
  random: () => number = Math.random
): number {
  const ceiling = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** failedAttempts);
  return ceiling / 2 + (ceiling / 2) * random();
}
