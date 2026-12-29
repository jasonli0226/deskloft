/**
 * The connection to one launched agent. Terminal bytes are unredacted and only pass through:
 * nothing here may log or store them, or put them into an error.
 */
import {
  controlProtocols,
  loadControlToken,
  type ControlStatus,
} from "./controlApi.ts";
import { useControlStore } from "./controlStore.ts";
import { reconnectDelayMs } from "../reconnect.ts";

export type TerminalPhase = "connecting" | "open" | "reconnecting" | "gone" | "unauthorized";

/** Half of what the hub accepts in one message. */
export const MAX_INPUT_BYTES = 32 * 1024;
/**
 * Browsers cannot slow down a WebSocket. With more output than this in the queue, a new
 * connection is faster: tmux then sends only the current screen.
 */
export const MAX_UNSHOWN_BYTES = 4 * 1024 * 1024;
const NO_TERMINAL = 4004;
/** What browsers report for a connection that failed. */
const NEVER_OPENED = 1006;

export interface TerminalSize {
  cols: number;
  rows: number;
}

export interface TerminalViewer {
  size: () => TerminalSize;
  /** `closeCode` tells why the last connection ended. */
  onPhase: (phase: TerminalPhase, closeCode?: number) => void;
  /** Call `done` once the bytes are on the screen. */
  onOutput: (bytes: Uint8Array, done: () => void) => void;
}

export interface TerminalConnection {
  /** Does nothing until the screen is shown: input must not reach a prompt nobody has seen. */
  send: (data: string) => void;
  sendBytes: (bytes: Uint8Array<ArrayBuffer>) => void;
  resize: (size: TerminalSize) => void;
  /** Connects now, if it is waiting or has given up. */
  retry: () => void;
  close: () => void;
}

interface Environment {
  /** `null` without a token. */
  createSocket: () => WebSocket | null;
  askStatus: () => Promise<ControlStatus>;
  delayMs: (failedAttempts: number) => number;
}

/** What to do after a socket has closed. `status` only counts if it never opened. */
export function nextPhase(
  closeCode: number,
  wasOpen: boolean,
  status: ControlStatus
): TerminalPhase {
  if (closeCode === NO_TERMINAL) return "gone";
  if (wasOpen) return "reconnecting";
  if (status.kind === "unauthorized") return "unauthorized";
  return status.kind === "off" ? "gone" : "reconnecting";
}

const isInsideCharacter = (byte: number) => (byte & 0xc0) === 0x80;

/** Never splits a UTF-8 character. `maxBytes` must be at least 4, the longest one. */
export function splitInput(data: string, maxBytes: number): Uint8Array<ArrayBuffer>[] {
  const bytes = new TextEncoder().encode(data);
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(start + maxBytes, bytes.length);
    while (end < bytes.length && isInsideCharacter(bytes[end])) end -= 1;
    parts.push(bytes.slice(start, end));
    start = end;
  }
  return parts;
}

function browserEnvironment(terminalId: string): Environment {
  return {
    createSocket: () => {
      const token = loadControlToken();
      if (!token) return null;
      const { protocol, host } = window.location;
      const scheme = protocol === "https:" ? "wss:" : "ws:";
      const path = `/ws/terminals/${encodeURIComponent(terminalId)}`;
      return new WebSocket(`${scheme}//${host}${path}`, controlProtocols(token));
    },
    askStatus: () => useControlStore.getState().refresh(),
    delayMs: reconnectDelayMs,
  };
}

export const connectTerminal = (terminalId: string, viewer: TerminalViewer) =>
  openTerminal(viewer, browserEnvironment(terminalId));

/** Stays connected until it is closed, the terminal is gone or the hub refuses the token. */
export function openTerminal(viewer: TerminalViewer, env: Environment): TerminalConnection {
  let isClosed = false;
  /** Whether nothing happens now, except for `retryTimer`. */
  let isIdle = false;
  let failedAttempts = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let socket: WebSocket | null = null;
  /** The socket, once it has shown the screen. */
  let shown: WebSocket | null = null;

  const isOpen = (candidate: WebSocket | null): candidate is WebSocket =>
    candidate?.readyState === 1;
  const sendSize = ({ cols, rows }: TerminalSize) => {
    if (isOpen(socket)) socket.send(JSON.stringify({ type: "resize", cols, rows }));
  };
  const sendBytes = (bytes: Uint8Array<ArrayBuffer>) => {
    if (isOpen(shown)) shown.send(bytes);
  };

  const enter = (phase: TerminalPhase, closeCode?: number) => {
    viewer.onPhase(phase, closeCode);
    isIdle = true;
    if (phase !== "reconnecting") return;
    retryTimer = setTimeout(connect, env.delayMs(failedAttempts));
    failedAttempts += 1;
  };

  const recover = async (closeCode: number, wasOpen: boolean) => {
    if (wasOpen) return enter(nextPhase(closeCode, true, { kind: "unreachable" }), closeCode);
    // Browsers hide why a socket did not open.
    const status = await env.askStatus();
    if (!isClosed) enter(nextPhase(closeCode, false, status), closeCode);
  };

  const connect = () => {
    isIdle = false;
    const current = env.createSocket();
    if (!current) return void recover(NEVER_OPENED, false);
    let wasOpen = false;
    let unshownBytes = 0;
    socket = current;
    current.binaryType = "arraybuffer";
    current.onopen = () => {
      wasOpen = true;
      sendSize(viewer.size());
    };
    current.onmessage = ({ data }: MessageEvent) => {
      if (isClosed || !isOpen(current) || !(data instanceof ArrayBuffer)) return;
      if (shown !== current) {
        shown = current;
        failedAttempts = 0;
        viewer.onPhase("open");
      }
      unshownBytes += data.byteLength;
      viewer.onOutput(new Uint8Array(data), () => (unshownBytes -= data.byteLength));
      if (unshownBytes > MAX_UNSHOWN_BYTES) current.close();
    };
    current.onclose = ({ code }) => {
      if (!isClosed) void recover(code, wasOpen);
    };
  };

  viewer.onPhase("connecting");
  connect();

  return {
    send: (data) => splitInput(data, MAX_INPUT_BYTES).forEach(sendBytes),
    sendBytes,
    resize: sendSize,
    retry: () => {
      if (!isIdle || isClosed) return;
      clearTimeout(retryTimer);
      viewer.onPhase("connecting");
      connect();
    },
    close: () => {
      isClosed = true;
      clearTimeout(retryTimer);
      socket?.close();
    },
  };
}
