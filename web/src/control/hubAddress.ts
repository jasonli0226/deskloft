/**
 * The hub listens on 127.0.0.1 only. `localhost` can also mean the IPv6 address, where another
 * program could listen and receive the token. Returns the better address of such a page.
 */
export function saferAddress(page: Pick<URL, "protocol" | "hostname" | "port">): string | null {
  if (page.hostname.toLowerCase() !== "localhost") return null;
  return `${page.protocol}//127.0.0.1${page.port ? `:${page.port}` : ""}`;
}
