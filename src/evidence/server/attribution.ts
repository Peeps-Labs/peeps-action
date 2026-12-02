/**
 * The HAR as a check, never a bound (PQA-3201 A4, FINAL §3.2). Pure.
 *
 * Per attempt: its HAR must be whole (a missing or partial one refuses, `exact_base_incomplete`:
 * the check can't pass vacuously), and every own-host request in it is in the test's bound, or
 * a static asset, or the recording is `route_unexplained`, naming the test and the route.
 *
 * Per invocation, counting **physical** requests by method and one normalised path on both
 * sides, before projecting any to a route:
 * - what the app served beyond what the browsers saw is the invocation's excess. Excess on a
 *   **known route** is shared across the invocation (FINAL: the server adds it to every
 *   member's observable set); excess on anything else is `served_unexplained`. No bound
 *   explains excess: an all-routes member says nothing about its neighbours;
 * - the app serving fewer than the browsers saw is a contradiction: the log missed a request;
 * - a lost or uncounted log, and the app rewriting its build, refuse.
 *
 * Static assets: `/_next/static/*`, the build's own, the app's `public/` files, the favicon and
 * metadata files, and `next/image` with no own-host url. `next/image?url=/x` is a request to
 * `/x`: Next runs that route internally (BUILD-PLAN §10). `/_next/data` is its page; any other
 * `/_next/` path refuses. The work stops at its budget (`closure_over_budget`).
 */
import { isBuildStatic } from "./static-path";
import { surfaceMeetsFetched } from "../../reach/match";
import type { QualificationCause, TestBound } from "./bound-types";
import type { RequestLine, RequestLog } from "./request-log";

export interface AttemptRequests {
  run: string;
  retry: number;
  bound: TestBound;
  /** Every own-host request in the attempt's HAR, one per physical request, the browser's own answers left out. */
  requests: Array<{ path: string; method?: string; cached?: boolean }>;
  /** The HAR was there and read in full. */
  complete: boolean;
}

export interface InvocationInput {
  log: RequestLog;
  attempts: AttemptRequests[];
  /** The app rewrote a built file during this invocation (`record.ts`). */
  buildChanged?: boolean;
}

export interface AttributionInput {
  /** Every route the build has, as matchers (`/c/:id`). */
  routes: string[];
  /** The build's static assets, as paths (`/_next/static/chunks/x.js`). */
  staticAssets: ReadonlySet<string>;
  /** The app's `public/` files, as paths (`/logo.svg`). */
  publicFiles?: ReadonlySet<string>;
  basePath?: string;
  buildId: string;
  invocations: InvocationInput[];
  /** Requests checked, at most: past it, attribution stops and refuses. */
  budget?: number;
  /** The caller's clock: true once its time is up, and attribution stops (`closure_over_budget`). */
  shouldStop?: () => boolean;
}

export interface AttributionResult {
  qualification: { cause: QualificationCause | null; run: string | null; route: string | null };
  invocations: Array<{ runs: string[]; excess: string[]; servedUnexplained: boolean }>;
  /** By member run: every own-host request of every attempt landed on a recorded route (all_routes precision, i). */
  landed: Record<string, boolean>;
}

/** Enough for Peeps' suite in one invocation; the caller's 5 s clock is the other bound. */
export const ATTRIBUTION_BUDGET = 500_000;

const NEXT_DATA = /^\/_next\/data\/([^/]+)\/(.*)\.json$/;
const METADATA = /^\/(?:favicon\.ico|robots\.txt|sitemap(?:-\d+)?\.xml|manifest\.(?:json|webmanifest)|(?:apple-)?icon[^/]*\.(?:png|jpe?g|ico|svg)|(?:opengraph|twitter)-image[^/]*\.(?:png|jpe?g|gif))$/;

/** One normalisation for the HAR and the log: no trailing slash; `next/image` keeps its own-host url. */
export function normalisePath(path: string): string {
  const [bare, query] = path.split("?", 2) as [string, string | undefined];
  const p = bare.length > 1 ? bare.replace(/\/+$/, "") : bare;
  // At the end of the path, so a basePath's (`/base/_next/image`) keeps its url too (review Fable re-check B10-R).
  if (p.endsWith("/_next/image") && query !== undefined) {
    const url = new URLSearchParams(query).get("url");
    return url && url.startsWith("/") && !url.startsWith("//") ? `${p}?url=${url}` : p;
  }
  return p;
}

export function attribute(input: AttributionInput): AttributionResult {
  const budget = input.budget ?? ATTRIBUTION_BUDGET;
  let spent = 0;
  let stopped = false;
  // Past the budget, or (asked every 1,024 requests) past the caller's clock: stop, and refuse below.
  const over = () => {
    if (!stopped && (spent > budget || (spent % 1024 === 0 && input.shouldStop?.() === true))) stopped = true;
    return stopped;
  };
  let qualification: AttributionResult["qualification"] = { cause: null, run: null, route: null };
  const refuse = (cause: QualificationCause, run: string | null = null, route: string | null = null) => {
    if (qualification.cause === null) qualification = { cause, run: run === "" ? null : run, route };
  };
  const base = input.basePath && input.basePath !== "/" ? input.basePath.replace(/\/+$/, "") : "";
  const knownRoute = (page: string) => input.routes.find((r) => surfaceMeetsFetched(r, page));
  /** The page a request is for, "static", or null for one that is no page. */
  const pageOf = (raw: string): string | "static" | null => {
    let path = normalisePath(raw);
    if (base && (path === base || path.startsWith(`${base}/`))) path = path.slice(base.length) || "/";
    // `next/image`'s own fetch of its url: whatever that url is, a static file or a route (review Fable B9).
    if (path.startsWith("/_next/image?url=")) {
      const inner = normalisePath(path.slice("/_next/image?url=".length));
      return inner.startsWith("/_next/image") ? null : pageOf(inner);
    }
    if (path === "/_next/image" || isBuildStatic(path) || input.staticAssets.has(path) || input.publicFiles?.has(path)) return "static";
    if (METADATA.test(path) && !knownRoute(path)) return "static";
    const data = NEXT_DATA.exec(path);
    if (data) return data[1] === input.buildId ? (data[2] === "index" ? "/" : `/${data[2]}`) : null;
    // No blanket `/_next/`: anything else under it resolves to no page the bound can name.
    if (path === "/_next" || path.startsWith("/_next/")) return null;
    return path;
  };
  // A verified bound covers its own routes; any other is checked against every recorded route (all_routes precision, i).
  const covers = (bound: TestBound, page: string) => (bound.state === "verified" ? bound.routes.some((route) => surfaceMeetsFetched(route, page)) : knownRoute(page) !== undefined);
  const landed: Record<string, boolean> = {};
  const key = (method: string | undefined, path: string) => `${(method ?? "GET").toUpperCase()} ${normalisePath(path)}`;
  const invocations: AttributionResult["invocations"] = [];
  for (const invocation of input.invocations) {
    if (stopped) break;
    // An unplanned attempt (run "") is checked but names no run.
    const runs = [...new Set(invocation.attempts.map((a) => a.run).filter((run) => run !== ""))].sort();
    if (invocation.buildChanged) refuse("build_changed");
    if (invocation.log.state === "request_log_lost") refuse("request_log_lost");
    if (invocation.log.state === "transport_uncounted") refuse("transport_uncounted");
    // Each attempt's own requests, against its own bound: a retry's are its own.
    const seen = new Map<string, number>();
    for (const attempt of [...invocation.attempts].sort((a, b) => (a.run < b.run ? -1 : a.run > b.run ? 1 : a.retry - b.retry))) {
      if (attempt.run !== "" && !(attempt.run in landed)) landed[attempt.run] = true;
      if (!attempt.complete) {
        refuse("exact_base_incomplete", attempt.run);
        if (attempt.run !== "") landed[attempt.run] = false;
      }
      for (const request of attempt.requests) {
        ++spent;
        if (over()) break;
        // A cache hit never reached the server, but its page is one the test observed (review Fable B8).
        if (!request.cached) {
          const k = key(request.method, request.path);
          seen.set(k, (seen.get(k) ?? 0) + 1);
        }
        const page = pageOf(request.path);
        if (page === "static") continue;
        const covered = page !== null && covers(attempt.bound, page);
        if (!covered && attempt.run !== "") landed[attempt.run] = false;
        // A miss on an all-routes member refuses nothing: it didn't land, so Peeps keeps it every-store.
        if (page === null || (!covered && attempt.bound.state === "verified")) refuse("route_unexplained", attempt.run, page ?? normalisePath(request.path));
      }
    }
    // What the app served, physical request by physical request.
    const served = new Map<string, number>();
    for (const l of invocation.log.lines as RequestLine[]) {
      ++spent;
      if (over()) break;
      const k = key(l.method, l.path);
      served.set(k, (served.get(k) ?? 0) + 1);
    }
    const excess = new Set<string>();
    let servedUnexplained = false;
    if (invocation.log.state === "ok" && !stopped) {
      for (const [k, count] of seen) {
        // Served fewer than the browsers saw: the log missed a request.
        if ((served.get(k) ?? 0) < count) refuse("served_unexplained", null, k.slice(k.indexOf(" ") + 1));
      }
      for (const [k, count] of served) {
        if (count <= (seen.get(k) ?? 0)) continue;
        const page = pageOf(k.slice(k.indexOf(" ") + 1));
        if (page === "static") continue;
        const route = page === null ? undefined : knownRoute(page);
        // Excess on a known route is shared across the invocation; anything else is unexplained.
        if (route) excess.add(route);
        else {
          servedUnexplained = true;
          refuse("served_unexplained", null, page ?? k.slice(k.indexOf(" ") + 1));
        }
      }
    }
    invocations.push({ runs, excess: [...excess].sort(), servedUnexplained });
  }
  if (stopped) refuse("closure_over_budget");
  // Stopped part way: what wasn't checked didn't land.
  if (stopped) for (const run of Object.keys(landed)) landed[run] = false;
  return { qualification, invocations, landed };
}

/** What the recording gathered, as attribution reads it (A4 wiring). */
export interface GatheredAttribution {
  invocations: Array<{ log: RequestLog | null; tests: string[]; buildChanged: boolean; index?: number }>;
  /** The reporter's attempt records: each with its run, retry and physical HAR requests. */
  records: Array<{ testId: string; runId: string; unplanned?: boolean; invocation?: number; retry: number; file?: string; line?: number; har: { complete?: boolean; captured?: boolean; requests?: Array<{ path: string; method?: string; cached?: boolean }> } | null }>;
  /** Each attempt's test's bound (A5, A6), by where the test is written; a test with none is all-routes. */
  boundFor: (record: GatheredAttribution["records"][number]) => TestBound | undefined;
  routes: string[];
  staticAssets: ReadonlySet<string>;
  buildId: string;
  /** The app's `public/` files, as served (review Fable B10). */
  publicFiles?: ReadonlySet<string>;
  /** The build's `basePath`, from its routes manifest. */
  basePath?: string;
}

const LOST: RequestLog = { state: "request_log_lost", lines: [], probes: 0, inFlight: 0, overflow: false };

export function attributionInputOf(gathered: GatheredAttribution): AttributionInput {
  return {
    routes: gathered.routes,
    staticAssets: gathered.staticAssets,
    buildId: gathered.buildId,
    ...(gathered.publicFiles ? { publicFiles: gathered.publicFiles } : {}),
    ...(gathered.basePath ? { basePath: gathered.basePath } : {}),
    invocations: gathered.invocations.map((invocation) => {
      const tests = new Set(invocation.tests);
      return {
        log: invocation.log ?? LOST,
        buildChanged: invocation.buildChanged,
        attempts: gathered.records
          // A record that names its invocation belongs to that one only (Fable B1: a setup test runs in each).
          .filter((record) => tests.has(record.testId) && (record.invocation === undefined || invocation.index === undefined || record.invocation === invocation.index))
          .map((record) => ({
            run: record.runId,
            retry: record.retry,
            // An attempt Peeps never planned is bounded by nothing it selects: all routes, its HAR still checked.
            bound: (record.unplanned ? undefined : gathered.boundFor(record)) ?? { state: "all_routes" as const, cause: "address" as const },
            requests: record.har?.requests ?? [],
            // No HAR, a partial one, or one with no physical requests read: the check can't pass on it.
            // The physical capture's own flag (a whole trace, whatever paths it holds), not v2's "has paths" (review Fable B11).
            complete: record.har !== null && record.har.requests !== undefined && (record.har.captured ?? record.har.complete !== false) === true,
          })),
      };
    }),
  };
}

/** What attribution found, for the job's log: each invocation's excess, and why it refuses if it does. */
export function attributionLines(result: AttributionResult, routes: string[] = []): string[] {
  // A route pattern, never a raw path: a token in a segment must not reach the log (review sol 18).
  const shown = (path: string) => routes.find((r) => surfaceMeetsFetched(r, path)) ?? path.split("/").map((seg) => (/\d|^.{25,}$/.test(seg) ? ":id" : seg)).join("/");
  const lines = result.invocations.map((invocation, i) => `invocation ${i + 1}: excess ${invocation.excess.length > 0 ? invocation.excess.join(", ") : "none"}, served unexplained: ${invocation.servedUnexplained ? "yes" : "no"}`);
  const { cause, run, route } = result.qualification;
  lines.push(cause === null ? "attribution: every request is in its test's bound" : `attribution refuses: ${cause}${run ? ` (run ${run})` : ""}${route ? ` at ${shown(route)}` : ""}`);
  return lines;
}
