/**
 * Puts an xterm.js terminal into the page and connects it. Terminal content only goes to
 * xterm.js, which draws it as text.
 */
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { CharacterWidths } from "./characterWidth";
import { measureExactWidths } from "./measureWidths";
import {
  bindInput,
  createReplyGate,
  createVersionReply,
  handleTerminalKey,
  isScrolledBack,
} from "./terminalInput";
import { connectTerminal, type TerminalPhase } from "./terminalSocket";
import { prefersReducedMotion } from "../reducedMotion";

const FIT_DELAY_MS = 50;
const FONT_SIZE = 13;
const HYPERLINK_SEQUENCE = 8;
const VERSION_QUERY = { prefix: ">", final: "q" };
const THEME = { background: "#0d1117", foreground: "#e6edf3", cursor: "#7dd3fc" };

export interface TerminalEvents {
  onPhase: (phase: TerminalPhase, closeCode?: number) => void;
  onScrolledBack: (isScrolledBack: boolean) => void;
}

export interface MountedTerminal {
  focus: () => void;
  retry: () => void;
  dispose: () => void;
}

function createTerminal(): Terminal {
  const terminal = new Terminal({
    allowProposedApi: true, // For `unicode`.
    cursorBlink: !prefersReducedMotion(),
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, "DejaVu Sans Mono", monospace',
    macOptionClickForcesSelection: true,
    scrollback: 0, // tmux keeps the history.
    theme: THEME,
  });
  terminal.unicode.register(new CharacterWidths());
  terminal.unicode.activeVersion = "tmux";
  // A program could hide the real address of a link. The clipboard (52) and the window title
  // (0 and 2) need no handler, because xterm.js alone does not act on them.
  terminal.parser.registerOscHandler(HYPERLINK_SEQUENCE, () => true);
  return terminal;
}

/** Clicks on the 3D scene do not always move the focus by themselves. */
function leaveOnOutsideClick(frame: HTMLElement, terminal: Terminal) {
  return ({ target }: PointerEvent) => {
    if (!frame.contains(target as Node)) terminal.blur();
  };
}

/** `frame` gets the focus when the user leaves the terminal with the keyboard. */
export function mountTerminal(
  screen: HTMLElement,
  frame: HTMLElement,
  terminalId: string,
  { onPhase, onScrolledBack }: TerminalEvents
): MountedTerminal {
  const terminal = createTerminal();
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  terminal.open(screen);
  measureExactWidths(screen);
  // Not an option from the start: only a change makes xterm.js measure again.
  terminal.options.fontSize = FONT_SIZE;
  fit.fit();

  const releaseInput = bindInput(screen, frame, terminal);
  const leave = leaveOnOutsideClick(frame, terminal);
  document.addEventListener("pointerdown", leave, true);

  let hasOutput = false;
  const replies = createReplyGate((data, done) => terminal.write(data, done));
  const connection = connectTerminal(terminalId, {
    size: () => ({ cols: terminal.cols, rows: terminal.rows }),
    onPhase: (phase, closeCode) => {
      // The previous connection may have ended in the middle of anything.
      if (phase === "open" && hasOutput) replies.restart();
      if (phase === "open") version.connected();
      onPhase(phase, closeCode);
    },
    onOutput: (bytes, done) => {
      hasOutput = true;
      terminal.write(bytes, done);
    },
  });
  const send = (data: string) => {
    if (replies.isOpen()) connection.send(data);
  };
  terminal.attachCustomKeyEventHandler((event) =>
    handleTerminalKey(event, { onLeave: () => frame.focus(), onSend: send })
  );
  const version = createVersionReply(replies.isOpen, send);
  terminal.parser.registerCsiHandler(VERSION_QUERY, () => {
    version.asked();
    return true;
  });
  terminal.onData(send);
  terminal.onBinary((data) => {
    if (!replies.isOpen()) return;
    connection.sendBytes(Uint8Array.from(data, (char) => char.charCodeAt(0)));
  });
  terminal.onResize(connection.resize);
  // tmux sets the title. Version 3.2 also lets programs set it, so there the hint can be wrong.
  terminal.onTitleChange((title) => onScrolledBack(isScrolledBack(title)));

  let fitTimer: number | undefined;
  const observer = new ResizeObserver(() => {
    window.clearTimeout(fitTimer);
    fitTimer = window.setTimeout(() => fit.fit(), FIT_DELAY_MS);
  });
  observer.observe(screen);

  return {
    focus: () => terminal.focus(),
    retry: connection.retry,
    dispose: () => {
      connection.close();
      observer.disconnect();
      window.clearTimeout(fitTimer);
      document.removeEventListener("pointerdown", leave, true);
      releaseInput();
      terminal.dispose();
    },
  };
}
