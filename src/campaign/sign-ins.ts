/**
 * What a sign-in the repository's own script made holds: whether it is one,
 * which of its values are secrets, and what a browser with it sends the app.
 */

/** The customer's script, repo-relative. README.md says what it is given and must write. */
export const SIGN_IN_HOOK = ".peeps/campaign/sign-in";

interface Cookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  /** Seconds since the epoch; -1 for one that lasts as long as the browser. */
  expires?: number;
  secure?: boolean;
}
export interface StorageState {
  cookies: Cookie[];
  origins: { origin: string; localStorage: { name: string; value: string }[] }[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const listOf = (value: unknown, ok: (entry: Record<string, unknown>) => boolean) =>
  Array.isArray(value) && value.every((entry) => isRecord(entry) && ok(entry));
const texts = (entry: Record<string, unknown>, ...keys: string[]) => keys.every((key) => typeof entry[key] === "string");

/** Null for anything but Playwright's `storageState`. No parser's message is passed on: it quotes the text. */
export function parseStorageState(text: string): StorageState | null {
  let state: unknown;
  try {
    state = JSON.parse(text);
  } catch {
    return null;
  }
  const whole =
    isRecord(state) &&
    listOf(
      state.cookies,
      (c) =>
        texts(c, "name", "value", "domain", "path") &&
        (c.expires === undefined || typeof c.expires === "number") &&
        (c.secure === undefined || typeof c.secure === "boolean"),
    ) &&
    listOf(state.origins, (o) => texts(o, "origin") && listOf(o.localStorage, (entry) => texts(entry, "name", "value")));
  return whole ? (state as unknown as StorageState) : null;
}

/** Every text in a value, and in JSON it holds: a token is often kept inside some. */
function textsIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(textsIn);
  if (isRecord(value)) return Object.values(value).flatMap(textsIn);
  if (typeof value !== "string") return [];
  try {
    const inner: unknown = JSON.parse(value);
    if (typeof inner === "object") return [value, ...textsIn(inner)];
  } catch {
    // Not JSON: a text of its own.
  }
  return [value];
}

/**
 * A setting such as `dark` or a page's name lets nobody in, and hidden it would
 * blank out half of what a failure says and words in the repository's own files.
 * A session's token is longer, and holds no space.
 */
const mayLetIn = (min: number) => (text: string) => text.length >= min && !/\s/.test(text) && !/^[^@]+@[^@]+$/.test(text);

export function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** What must be masked from now on: whatever in a cookie or the pages' storage could be a token. */
export function secretsOf(state: StorageState): string[] {
  const cookies = state.cookies.flatMap(({ value }) => [value, ...textsIn(decoded(value))]).filter(mayLetIn(8));
  const stored = state.origins.flatMap(({ origin: _name, localStorage, ...rest }) => [
    ...localStorage.flatMap(({ value }) => textsIn(value)),
    // Such as IndexedDB, which newer Playwrights save too.
    ...textsIn(rest),
  ]);
  return [...new Set([...cookies, ...stored.filter(mayLetIn(16))])];
}

/**
 * The `Cookie` header a browser with this sign-in sends the app's pages, or ""
 * when it holds none for them. A cookie kept to one path is left out: the
 * proxy looks for all of these in every request of that person's.
 */
export function cookieHeader(state: StorageState, origin: string, now = Date.now()): string {
  const { hostname, protocol } = new URL(origin);
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(hostname);
  return state.cookies
    .filter(
      (c) =>
        (c.domain.startsWith(".") ? `.${hostname}`.endsWith(c.domain) : c.domain === hostname) &&
        c.path === "/" &&
        (!c.secure || protocol === "https:" || local) &&
        (c.expires === undefined || c.expires <= 0 || c.expires * 1000 > now),
    )
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
}

/** How a report says which roles sent a request, among its cookies. Peeps reads it under this name. */
export const SIGNED_IN_AS = "peeps-signed-in-as";

/** The roles all of whose cookies a request's `Cookie` header holds. */
export function rolesOf(header: string, signIns: { role: string; cookies: string }[]): string[] {
  const sent = header.split(/;\s*/);
  return signIns.filter(({ cookies }) => cookies !== "" && cookies.split("; ").every((cookie) => sent.includes(cookie))).map(({ role }) => role);
}
