/**
 * Puts an xterm.js terminal into the page and connects it. Terminal content only goes to
 * xterm.js, which draws it as text.
 */
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { CharacterWidths } from "./characterWidth";
import { connectTerminal, type TerminalPhase } from "./terminalSocket";

const FIT_DELAY_MS = 50;
const KEY_EVENTS = ["keydown", "keypress", "keyup"] as const;
const FULL_RESET = "\x1bc";
const HYPERLINK_SEQUENCE = 8;
/** All control characters except tab and line breaks. */
const PASTED_CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;
const THEME = { background: "#0d1117", foreground: "#e6edf3", cursor: "#7dd3fc" };

export interface MountedTerminal {
  retry: () => void;
  dispose: () => void;
}

/** `Escape` alone and `Tab` belong to the agent, so leaving needs its own keys. */
const isLeaveKey = (event: KeyboardEvent) =>
  event.key === "Escape" && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey;

function createTerminal(): Terminal {
  const terminal = new Terminal({
    allowProposedApi: true, // For `unicode`.
    cursorBlink: true,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, "DejaVu Sans Mono", monospace',
    fontSize: 13,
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

/** Pasted control characters could end the paste early, and then press Enter. */
function pasteWithoutControls(terminal: Terminal) {
  return (event: ClipboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const text = event.clipboardData?.getData("text/plain");
    if (text) terminal.paste(text.replace(PASTED_CONTROLS, ""));
  };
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
  onPhase: (phase: TerminalPhase, closeCode?: number) => void
): MountedTerminal {
  const terminal = createTerminal();
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  terminal.open(screen);
  fit.fit();

  terminal.attachCustomKeyEventHandler((event) => {
    if (!isLeaveKey(event)) return true;
    event.preventDefault();
    if (event.type === "keydown") frame.focus();
    return false;
  });
  // xterm.js has seen the keys by now. Shortcuts of the page must not.
  const keepKeys = (event: Event) => event.stopPropagation();
  for (const name of KEY_EVENTS) screen.addEventListener(name, keepKeys);
  screen.addEventListener("paste", pasteWithoutControls(terminal), true);
  const leave = leaveOnOutsideClick(frame, terminal);
  document.addEventListener("pointerdown", leave, true);

  let hasOutput = false;
  const connection = connectTerminal(terminalId, {
    size: () => ({ cols: terminal.cols, rows: terminal.rows }),
    onPhase: (phase, closeCode) => {
      // The previous connection may have ended in the middle of anything.
      if (phase === "open" && hasOutput) terminal.write(FULL_RESET);
      onPhase(phase, closeCode);
    },
    onOutput: (bytes, done) => {
      hasOutput = true;
      terminal.write(bytes, done);
    },
  });
  terminal.onData(connection.send);
  terminal.onBinary((data) =>
    connection.sendBytes(Uint8Array.from(data, (char) => char.charCodeAt(0)))
  );
  terminal.onResize(connection.resize);

  let fitTimer: number | undefined;
  const observer = new ResizeObserver(() => {
    window.clearTimeout(fitTimer);
    fitTimer = window.setTimeout(() => fit.fit(), FIT_DELAY_MS);
  });
  observer.observe(screen);

  return {
    retry: connection.retry,
    dispose: () => {
      connection.close();
      observer.disconnect();
      window.clearTimeout(fitTimer);
      document.removeEventListener("pointerdown", leave, true);
      terminal.dispose();
      for (const name of KEY_EVENTS) screen.removeEventListener(name, keepKeys);
    },
  };
}
