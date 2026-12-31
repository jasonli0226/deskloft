/** Hub token handling. The token never goes into a URL, where history and logs would keep it. */

const TOKEN_KEY = "deskloft.token";
const TOKEN_PARAM = "token";
const SOCKET_PROTOCOL = "deskloft.v1";
/** Browsers cannot set headers on a WebSocket, except for the list of subprotocols. */
const TOKEN_PROTOCOL_PREFIX = "deskloft.token.";
const UNAUTHORIZED = 401;
/** On a dead network a request can hang for minutes, and the page reconnects only after it. */
const TOKEN_CHECK_LIMIT_MS = 10_000;

/** Used when the browser blocks session storage. */
let memoryToken: string | null = null;

/** Hex, because subprotocol names allow only some characters. */
export function toHex(text: string): string {
  return Array.from(new TextEncoder().encode(text), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

export function socketProtocols(token: string | null): string[] {
  return token ? [SOCKET_PROTOCOL, TOKEN_PROTOCOL_PREFIX + toHex(token)] : [];
}

/** `cleanUrl` is the address without the token, or `null` when there is nothing to remove. */
export function splitTokenFromUrl(href: string): {
  token: string | null;
  cleanUrl: string | null;
} {
  const url = new URL(href);
  if (!url.searchParams.has(TOKEN_PARAM)) return { token: null, cleanUrl: null };
  const token = url.searchParams.get(TOKEN_PARAM) || null;
  url.searchParams.delete(TOKEN_PARAM);
  return { token, cleanUrl: url.pathname + url.search + url.hash };
}

export function saveToken(token: string) {
  memoryToken = token;
  try {
    window.sessionStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Ignore storage access restrictions
  }
}

/** Returns the token of this tab. Moves one from an old `?token=` link out of the address bar. */
export function loadToken(): string | null {
  const { token, cleanUrl } = splitTokenFromUrl(window.location.href);
  if (cleanUrl !== null) window.history.replaceState(window.history.state, "", cleanUrl);
  if (token) saveToken(token);
  try {
    return window.sessionStorage.getItem(TOKEN_KEY) ?? memoryToken;
  } catch {
    return memoryToken;
  }
}

/** No header for a token that a header cannot hold, so the hub refuses the request. */
export function bearerHeaders(token: string | null): Record<string, string> {
  const sendable = token !== null && /^[\x20-\x7e]+$/.test(token);
  return sendable ? { Authorization: `Bearer ${token}` } : {};
}

/** Browsers hide why a socket failed, so this asks the HTTP API whether it was the token. */
export async function isTokenRefused(token: string | null): Promise<boolean> {
  try {
    const response = await fetch("/api/v1/state", {
      headers: bearerHeaders(token),
      signal: AbortSignal.timeout(TOKEN_CHECK_LIMIT_MS),
    });
    return response.status === UNAUTHORIZED;
  } catch {
    // The hub is not reachable, which says nothing about the token.
    return false;
  }
}
