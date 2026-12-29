/**
 * xterm.js corrects the width of each character by the difference to its cell. It measures 32
 * characters for that, with `offsetWidth`, which is a whole number. The error is small, but it
 * adds up over a full row, which then gets wider than the terminal and loses its end.
 */
const MEASURED = ".xterm-char-measure-element";

/**
 * Lets xterm.js measure without rounding. What it has measured before does not change, so do
 * this before the final font size is set.
 */
export function measureExactWidths(terminal: ParentNode) {
  for (const element of terminal.querySelectorAll<HTMLElement>(MEASURED)) {
    Object.defineProperty(element, "offsetWidth", {
      get: () => element.getBoundingClientRect().width,
    });
  }
}
