/**
 * The app's own hosts, as the request readers compare them (`foreignHost`): the `host[:port]` of
 * each URL the job knows as the app's (its ready URL, a project's baseURL), lowercase. Pure, and
 * free of the TypeScript parser, so the action's own bundle can read it (review Fable final, non-blocking 5).
 */
export function hostsOf(urls: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const url of urls) {
    try {
      const host = new URL(url).host.toLowerCase();
      if (host !== "") out.add(host);
    } catch {
      // Not a URL: no host.
    }
  }
  return out;
}
