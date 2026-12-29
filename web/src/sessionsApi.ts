import { loadToken } from "./auth.ts";

export interface DismissResult {
  ok: boolean;
  status: number;
  error?: string;
}

type FetchLike = (
  input: string,
  init?: RequestInit
) => Promise<{ ok: boolean; status: number }>;

/**
 * Calls `DELETE /api/v1/sessions/:id` on the hub, attaching the session's bearer
 * token when present. Returns `ok: true` for 204 (removed) and 404 (already gone).
 */
export async function dismissSession(
  sessionId: string,
  options: { token?: string | null; fetchImpl?: FetchLike } = {}
): Promise<DismissResult> {
  const token = options.token !== undefined ? options.token : loadToken();
  const fetchFn = options.fetchImpl ?? fetch;

  const headers: Record<string, string> = {};
  if (token && /^[\x20-\x7e]+$/.test(token)) {
    headers.Authorization = `Bearer ${token}`;
  }

  const url = `/api/v1/sessions/${encodeURIComponent(sessionId)}`;
  try {
    const response = await fetchFn(url, { method: "DELETE", headers });
    if (response.ok || response.status === 404) {
      return { ok: true, status: response.status };
    }
    if (response.status === 401) {
      return { ok: false, status: 401, error: "Hub token required or invalid" };
    }
    return {
      ok: false,
      status: response.status,
      error: `Hub returned HTTP ${response.status}`,
    };
  } catch {
    return { ok: false, status: 0, error: "Could not reach DeskLoft hub" };
  }
}
