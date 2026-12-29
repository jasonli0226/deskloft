/**
 * The token field can appear, and take the focus, while the user types to an agent. That text
 * must not be sent as a token.
 */

/** Without a key for this long, the user has noticed the field. */
export const QUIET_MS = 1000;
/** The hub accepts no other tokens; see `control_token` in `src/control.rs`. */
const POSSIBLE_TOKEN = /^[\x21-\x7e]{16,}$/;

export const isPossibleToken = (text: string) => POSSIBLE_TOKEN.test(text.trim());

/** Calls `onQuiet` once, when no key was pressed for a while. */
export function waitForQuiet(onQuiet: () => void) {
  let timer = setTimeout(onQuiet, QUIET_MS);
  return {
    keyPressed: () => {
      clearTimeout(timer);
      timer = setTimeout(onQuiet, QUIET_MS);
    },
    stop: () => clearTimeout(timer),
  };
}
