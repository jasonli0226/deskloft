import { bearerHeaders, loadToken } from "./auth.ts";

export interface HubSource {
  name: string;
  ok: boolean;
}

export interface HubHealth {
  /** What the hub watches to find agents. Empty in demo mode and with `--no-watch`. */
  sources: HubSource[];
  lastHookAt: string | null;
}

type FetchLike = (
  input: string,
  init?: RequestInit
) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

/** `null` if the hub does not answer, or refuses to tell without a token. */
export async function fetchHubHealth(
  options: { token?: string | null; fetchImpl?: FetchLike } = {}
): Promise<HubHealth | null> {
  const token = options.token !== undefined ? options.token : loadToken();
  const fetchFn = options.fetchImpl ?? fetch;
  try {
    const response = await fetchFn("/api/v1/health", { headers: bearerHeaders(token) });
    return response.ok ? parseHealth(await response.json()) : null;
  } catch {
    // The page shows a lost connection on its own.
    return null;
  }
}

function parseHealth(body: unknown): HubHealth | null {
  const { sources, last_hook_at: lastHookAt } = (body ?? {}) as {
    sources?: HubSource[];
    last_hook_at?: string;
  };
  return Array.isArray(sources) ? { sources, lastHookAt: lastHookAt ?? null } : null;
}

export function failedSources(health: HubHealth | null): string[] {
  return (health?.sources ?? []).filter((source) => !source.ok).map((source) => source.name);
}

export function workingSources(health: HubHealth | null): string[] {
  return (health?.sources ?? []).filter((source) => source.ok).map((source) => source.name);
}
