/**
 * What a request may do, by its address, method and body: the host rules, what
 * is never sent to an app other people use, and what is never sent as someone
 * who is let in. No I/O: whatever sends a request asks here first.
 */
import { inWords, saysPhrase } from "./words";

/** The part of a project's guardrails a request is judged by. */
export interface RequestRules {
  hosts: { origin: string; production: boolean }[];
  /** An Owner's permission for production hosts, until a moment in ISO form. */
  productionAllowance: { hosts: string[]; until: string } | null;
  /** False refuses every request that could save something. */
  allowWrites: boolean;
  /** tRPC's mount point; a GET under it can't save, as tRPC refuses a mutation by GET. */
  trpcPath: string | null;
}

export interface Refusal {
  rule: "host" | "production" | "account" | "write" | "delete" | "action";
  why: string;
}

export interface OutgoingRequest {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: string | null;
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
export const isReadMethod = (method: string) =>
  READ_METHODS.has(method.toUpperCase());

/** The host rules alone, which is all a proxy can judge of an encrypted request. */
export function hostRefusal(
  settings: RequestRules,
  url: string,
  now: Date,
): Refusal | null {
  // The parser undoes the usual disguises first: case, decimal and hex IPs,
  // backslashes, default ports. What is left must equal an entry.
  if (!URL.canParse(url))
    return { rule: "host", why: "the address can't be read" };
  const parsed = new URL(url);
  if (parsed.username || parsed.password)
    return { rule: "host", why: "the address carries a user name or password" };
  const origin = parsed.origin;
  const host = settings.hosts.find((h) => h.origin === origin);
  if (!host)
    return {
      rule: "host",
      why: `${parsed.protocol}//${parsed.host} is not one of the project's own hosts`,
    };
  if (!host.production) return null;
  const allowance = settings.productionAllowance;
  if (!allowance?.hosts.includes(origin))
    return {
      rule: "production",
      why: `${origin} is production and no Owner has allowed it`,
    };
  if (Date.parse(allowance.until) <= now.getTime())
    return {
      rule: "production",
      why: `the Owner's permission for ${origin} has ended`,
    };
  return null;
}

// Matched anywhere in the decoded path and query, so bulkDeleteRuns and
// ?action=delete both count. Too many refusals cost a blocked item; one too few
// costs data.
const DESTROYS =
  /delet|remov|destroy|purge|erase|wipe|truncat|revok|deactivat|archiv|unsubscribe|disconnect|uninstall/i;
// Only in a write: opening "/runs/5/cancel" cancels nothing.
const DESTROYS_BY_WRITE = /cancel|close|transfer|reset|clear/i;
const PAYS_OR_WRITES_TO_PEOPLE =
  /billing|payment|payout|refund|stripe|checkout|subscription|invit|e-?mail|notif|resend|send-|\/send|magic-?link|forgot|reset-?password|password-?reset|request-?password/i;

/** The address or the words of a link that does something when merely followed. */
const ACTS_WHEN_OPENED =
  /(^|[/_\s-])(re-?send|send|checkout|accept|confirm|approve|make|promote|magic-?link|(sign|log)[\s-]?out)([/_\s-]|$)/i;
export const actsWhenOpened = (text: string) => ACTS_WHEN_OPENED.test(text);

function decoded(text: string): string {
  // Twice, because some servers decode twice; %64elete is still delete. Piece by
  // piece, so a stray % elsewhere doesn't leave the rest undecoded.
  for (let i = 0; i < 2; i++)
    text = text.replace(/%([0-9a-f]{2})/gi, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
  return text;
}

const underPath = (path: string, base: string) =>
  path === base || path.startsWith(`${base}/`);

// "/settings/deleted-projects" lists what is gone; opening it deletes nothing.
// A write may not use the excuse: markDeleted is a delete.
const PAST_TENSE = /(delet|remov|archiv|revok|purg|deactivat)ed/gi;

/** A server that honours these would run another method than the one checked. */
const asksForAnotherMethod = (request: OutgoingRequest) =>
  Object.keys(request.headers ?? {}).some((h) =>
    /^x-(http-)?method(-override)?$/i.test(h),
  ) ||
  new URL(request.url).searchParams.has("_method") ||
  /["&?]?_method["=]/.test(request.body ?? "");

const destroysBy = (text: string, read: boolean) =>
  DESTROYS.test(text) || (!read && DESTROYS_BY_WRITE.test(text));

/** Every rule for one request. Null means it may be sent. */
export function requestRefusal(
  settings: RequestRules,
  request: OutgoingRequest,
  now: Date,
): Refusal | null {
  const host = hostRefusal(settings, request.url, now);
  if (host) return host;

  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  const path = decoded(url.pathname);
  const address = path + decoded(url.search);
  // A server that decodes "%2F..%2F" would open another address than this one.
  if (path.split(/[\\/]/).includes(".."))
    return { rule: "action", why: "its address climbs out of its own path" };
  if (method === "DELETE")
    return { rule: "delete", why: "it is a delete, and nothing is deleted" };
  if (asksForAnotherMethod(request))
    return { rule: "action", why: "it asks the server to run another method" };

  const read = isReadMethod(method);
  if (!read && !settings.allowWrites)
    return { rule: "write", why: "this check may only read" };

  // A tRPC query only reads, but a subscription is a GET that can start something.
  if (
    read &&
    !streams(request) &&
    settings.trpcPath &&
    underPath(path, settings.trpcPath)
  )
    return null;
  const destroys = (text: string) => destroysBy(text, read);
  if (destroys(read ? address.replace(PAST_TENSE, "") : address))
    return { rule: "delete", why: "its address names a destructive action" };
  // A page about billing may be opened to see it refused; an API call there
  // may open a payment session or send mail even by GET.
  if (
    PAYS_OR_WRITES_TO_PEOPLE.test(address) &&
    (!read || underPath(path, "/api"))
  )
    return {
      rule: "action",
      why: "its address names billing, an invitation or a message to a person",
    };
  if (read && actsWhenOpened(path))
    return {
      rule: "action",
      why: "its address names something done just by opening it",
    };
  const body = read ? "" : actionInBody(request.body, { whole: true });
  if (destroys(body) || PAYS_OR_WRITES_TO_PEOPLE.test(body))
    return { rule: "action", why: "its body names a refused action" };
  return null;
}

const streams = (request: OutgoingRequest) =>
  Object.entries(request.headers ?? {}).some(
    ([k, v]) => /^accept$/i.test(k) && v.includes("text/event-stream"),
  );

/** An app other people use too: nothing puts its data back after a run. */
export interface SharedApp {
  /**
   * What else no test may do there, like "retry a run". An action is refused
   * when its name says every main word of an entry, in any order.
   */
  neverDo: readonly string[];
}

/** Any of `words`, whole, in a name written by `inWords`. */
const named = (words: string) => new RegExp(`(^|[-/])(${words})(?![a-z])`);

/** Not "find-one-and-delete" or "get-or-create". */
const READS =
  /(^|\/)(get|list|search|find|count|preview)(?![a-z]|(-one)?-(and|or)-)[^/]*$/;
const MEMBERS = named("members?|memberships?|roles?|seats?|super-?admins?");
const SIGNS_OUT = named("(sign|log)-?out");
const OWNERS = named(
  "orgs?|organi[sz]ations?|workspaces?|tenants?|accounts?|users?",
);
const SESSIONS = named("sessions?");

/**
 * Why a test may not send this to an app other people use, or null. A tRPC
 * batch is judged by each procedure in it. Its own rows may be deleted: a name
 * can't say whose a row is. `notWrites` are paths that take a POST and only read.
 */
export function sharedAppRefusal(
  { neverDo }: SharedApp,
  request: OutgoingRequest,
  notWrites: readonly RegExp[] = [],
): string | null {
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  const path = decoded(url.pathname);
  const said = (at: string, why: string) => `${method} ${at}: ${why}`;
  if (asksForAnotherMethod(request))
    return said(path, "it asks the server to run another method");

  const read = isReadMethod(method);
  const trpc = /^(.*\/trpc\/)(.+)$/.exec(path);
  const actions = trpc
    ? trpc[2]!.split(",").map((name) => trpc[1]! + name)
    : [path];
  const query = trpc ? "" : inWords(decoded(url.search));
  for (const at of actions) {
    const name = inWords(at);
    if (READS.test(name) || notWrites.some((p) => p.test(at))) continue;
    if (!read || streams(request)) {
      const does = trpc ? at : `${at} ${actionInBody(request.body)}`;
      const entry = neverDo.find((e) => saysPhrase(does, e));
      if (entry) return said(at, `this app's settings forbid "${entry}"`);
    }
    if (read && trpc) continue;
    // By GET only the address "/logout", not a page about signing out.
    if (read ? /\/(sign|log)-?out(\/|$)/.test(name) : SIGNS_OUT.test(name))
      return said(at, "it ends a sign-in that others use");
    if (!read) {
      // Signing in with an address and a password writes to nobody.
      const text =
        name.replace(/sign-?in\/email$/, "") +
        query +
        inWords(trpc ? "" : " " + actionInBody(request.body));
      if (MEMBERS.test(text))
        return said(at, "it changes who is a member or what they may do");
      if (PAYS_OR_WRITES_TO_PEOPLE.test(text))
        return said(at, "it pays, invites or writes to a person");
    } else if (!underPath(path, "/api")) continue;
    // The end of the address says what goes: "/orgs/5/tags/7" is a tag.
    const what =
      name
        .split("/")
        .concat(method === "DELETE" ? "delete" : [])
        .slice(-3)
        .join("/") + query;
    if (
      (OWNERS.test(what) && destroysBy(what, read)) ||
      (SESSIONS.test(what) && DESTROYS.test(what))
    )
      return said(at, "it ends an organization, an account or a session");
  }
  return null;
}

/**
 * What a body says it does, where one address serves many actions: a GraphQL
 * mutation, or the name an RPC call gives. `whole` adds the mutation's own
 * variables, which may say it too.
 */
function actionInBody(
  body: string | null | undefined,
  { whole = false } = {},
): string {
  if (!body || !/^\s*[[{]/.test(body)) return "";
  let sent: unknown;
  try {
    sent = JSON.parse(body);
  } catch {
    return whole ? body : "";
  }
  return [sent]
    .flat()
    .flatMap((call) => {
      if (typeof call !== "object" || call === null) return [];
      const { query, variables, ...rest } = call as Record<string, unknown>;
      const names = ["method", "op", "operation", "operationName", "action"]
        .map((key) => rest[key])
        .filter((name) => typeof name === "string");
      if (typeof query !== "string" || !/\bmutation\b/.test(query))
        return names;
      return [query, ...names, ...(whole ? [JSON.stringify(variables)] : [])];
    })
    .join(" ");
}
