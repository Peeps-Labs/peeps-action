/**
 * What a request to the app asks for, and how its answer is changed to break
 * it. No I/O: `breaking-proxy.ts` sends and answers.
 */

/** Text as a regular expression, so a wording and a pattern are one thing. */
export interface TextPattern {
  source: string;
  flags: string;
  /** For people. */
  label: string;
  /** The test's own regular expression, not a wording turned into one. */
  regex?: true;
}

/** One request as the proxy saw it. Bodies are null when they are not text. */
export interface Exchange {
  /** Epoch milliseconds the request arrived. */
  at: number;
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  requestBody: string | null;
  status: number;
  responseHeaders: Record<string, string | string[]>;
  responseBody: string | null;
}
type Asked = Pick<
  Exchange,
  "method" | "url" | "requestHeaders" | "requestBody"
>;

// --- What counts as a write ---------------------------------------------------

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/** Sent by the page on its own: keeping a session, analytics, error reports. */
export const SENT_BY_ITSELF =
  /\/auth\/(get-session|session|refresh|csrf|_log)\b|\/(telemetry|analytics|monitoring|beacon|collect|heartbeat|envelope|track|log|vitals|presence|ingest\/e)(\/|$)/i;

export const pathOf = (url: string) => new URL(url).pathname;
const isId = (part: string) =>
  /^\d+$/.test(part) ||
  /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(part) ||
  /^(?=.*\d)[A-Za-z0-9_-]{20,}$/.test(part);

/**
 * What a request asks for, the same from one run to the next: ids are left
 * out, and a tRPC batch is each procedure in it, since what is batched
 * together depends on timing.
 */
export function requestKeys(r: Asked): string[] {
  const path = pathOf(r.url);
  const trpc = /^(.*\/trpc)\/([\w.,-]+)$/.exec(path);
  if (trpc)
    return trpc[2]!.split(",").map((p) => `${r.method} ${trpc[1]}/${p}`);
  const plain = path
    .split("/")
    .map((part) => (isId(part) ? ":id" : part))
    .join("/");
  const action = r.requestHeaders["next-action"];
  if (action) return [`${r.method} ${plain} action ${action}`];
  const operation = graphqlOperation(r.requestBody);
  if (operation) return [`${r.method} ${plain} ${operation}`];
  const rsc = r.requestHeaders.rsc ? " rsc" : "";
  return [`${r.method} ${plain}${rsc}`];
}

/** "query Name" or "mutation Name" for a GraphQL body; null for any other. */
function graphqlOperation(body: string | null): string | null {
  if (!body?.includes('"query"')) return null;
  try {
    const { query, operationName } = JSON.parse(body) as Record<
      string,
      unknown
    >;
    if (typeof query !== "string") return null;
    // Only what is outside every bracket names an operation: fragments may come
    // first, and one document may hold several.
    const plain = query
      .replace(/"""[^]*?"""|"(?:[^"\\\n]|\\.)*"|#.*/g, "")
      .replace(/\bfragment\s+\w+/g, "");
    let outside = "";
    let depth = 0;
    for (const part of plain.split(/([(){}])/)) {
      if (part === "(" || part === "{") depth++;
      else if (part === ")" || part === "}") depth--;
      else if (depth === 0) outside += `${part};`;
    }
    const operations = [
      ...outside.matchAll(/\b(query|mutation|subscription)\b\s*(\w*)/g),
    ];
    const sent =
      operations.find(([, , name]) => name === operationName) ??
      operations.find(([, type]) => type === "mutation") ??
      operations[0];
    return sent ? `${sent[1]} ${sent[2]}` : "query";
  } catch {
    return null;
  }
}

export const cookiesOf = (header: string) =>
  header.split(/;\s*/).filter(Boolean);
/** Whether a request was sent with all the cookies of a sign-in. */
export const hasCookies = (header: string, signIn: string) => {
  const sent = cookiesOf(header);
  return cookiesOf(signIn).every((c) => sent.includes(c));
};

/** Whether a request asks the app to change something. */
export function isWrite(r: Asked, notWrites: readonly RegExp[]): boolean {
  if (!WRITE_METHODS.has(r.method)) return false;
  const path = pathOf(r.url);
  if (SENT_BY_ITSELF.test(path)) return false;
  if (notWrites.some((p) => p.test(path))) return false;
  return !requestKeys(r).some((k) => / query( |$)/.test(k));
}

// --- Breaking an answer -----------------------------------------------------------

export const isScript = (e: Pick<Exchange, "responseHeaders">) =>
  String(e.responseHeaders["content-type"]).includes("javascript");

export const regExp = (t: TextPattern, flags = "") =>
  new RegExp(t.source, t.flags + flags);

/** The ways a character is written in HTML, JSON, and JSON inside a script. */
const ESCAPED: Record<string, string> = {
  "&": "(?:&amp;|\\\\+u0026|&)",
  "<": "(?:&lt;|\\\\+u003[cC]|<)",
  ">": "(?:&gt;|\\\\+u003[eE]|>)",
  '"': '(?:&quot;|\\\\+"|\\\\+u0022|")',
  "'": "(?:&#x27;|&#39;|\\\\+u0027|')",
  " ": "(?:\\s|&nbsp;|\\\\+n)+",
};
/** A test's own pattern stays as it is: put into `/Saved +/`, a group would not parse. */
const inBody = (t: TextPattern) =>
  new RegExp(
    t.regex ? t.source : t.source.replace(/["'&<> ]/g, (c) => ESCAPED[c]!),
    t.flags + "g",
  );

/** Keeps the length and every escape, so the answer stays well formed. */
const scramble = (text: string) =>
  text.replace(/\\+u[0-9a-f]{4}|&#?\w+;|\\+.|[A-Za-z]|\d/gi, (c) =>
    c.length > 1
      ? c
      : /\d/.test(c)
        ? c === "9"
          ? "8"
          : String(Number(c) + 1)
        : c === "x" || c === "X"
          ? "z"
          : "x",
  );
const hidable = (found: string) =>
  found.length >= 3 && /\p{L}/u.test(found) && scramble(found) !== found;

/**
 * How much of what an open pattern (`/Allowed: .+/`) found is the text it began
 * in: up to the quote that closes it, a value put into it, or the next tag.
 */
function withinItsText(body: string, offset: number, found: string): string {
  const opened = /["'`>](?=[^"'`>]*$)/.exec(
    body.slice(Math.max(0, offset - 500), offset),
  )?.[0];
  const end = { '"': '"', "'": "'", "`": "`|\\$\\{", ">": "<" }[opened ?? ""];
  if (!end) return found;
  const close = new RegExp(`(?<!\\\\)(?:${end})`).exec(found);
  return close ? found.slice(0, close.index) : found;
}

/**
 * An answer without the text. In a script only quoted text is touched, and a
 * single word only as a whole string: the same word names variables there.
 */
export function hideText(
  body: string,
  texts: TextPattern[],
  script = false,
): string {
  let out = body;
  for (const t of texts) {
    const find = inBody(t);
    for (let match = find.exec(out); match; match = find.exec(out)) {
      const at = match.index;
      const found = t.regex ? withinItsText(out, at, match[0]) : match[0];
      const end = at + found.length;
      find.lastIndex = Math.max(end, at + 1);
      const oneWord = !/\s/.test(found);
      const whole = [out[at - 1], out[end]].every((c) => /["'`]/.test(c ?? ""));
      if (!hidable(found) || (script && oneWord && !whole)) continue;
      const hidden = scramble(found);
      // A pattern that fits any word fits the scrambled one too.
      if (!regExp(t).test(hidden))
        out = out.slice(0, at) + hidden + out.slice(end);
    }
  }
  return out;
}

type Fields = Record<string, unknown>;

/**
 * The recorded success for a write sent again with other values (a random
 * name): every text the two bodies differ in is swapped in the answer. Null
 * when they differ in more, since the answer would then speak of another write.
 */
export function answerFor(
  recorded: Pick<Exchange, "requestBody" | "responseBody">,
  requestBody: string | null,
): string | null {
  let answer = recorded.responseBody ?? "";
  if (recorded.requestBody === requestBody) return answer;
  let was: unknown;
  let is: unknown;
  try {
    was = JSON.parse(recorded.requestBody ?? "");
    is = JSON.parse(requestBody ?? "");
  } catch {
    return null;
  }
  const quoted = (s: string) => JSON.stringify(s).slice(1, -1);
  const swap = (a: unknown, b: unknown): boolean => {
    if (a === b) return true;
    if (typeof a === "string" && typeof b === "string" && a.length >= 3) {
      answer = answer.replaceAll(quoted(a), quoted(b));
      return true;
    }
    if (a && b && typeof a === "object" && typeof b === "object")
      return Object.keys({ ...a, ...b }).every((k) =>
        swap((a as Fields)[k], (b as Fields)[k]),
      );
    // A number may stand for anything; one the answer never repeats is no matter.
    return (
      typeof a === "number" &&
      typeof b === "number" &&
      !answer.includes(String(a))
    );
  };
  return swap(was, is) ? answer : null;
}
