/**
 * The HAR as a check, never a bound (PQA-3201 A4, FINAL §3.2). Pure.
 *
 * Per attempt: every own-host request the browser made is in the test's bound, or a static
 * asset the build names, or the recording is `route_unexplained`, naming the test and the
 * route: the scanner missed a primitive, so no bound it produced can be trusted.
 *
 * Per invocation, counting **physical** requests before projecting any to a route (a tRPC
 * batch is one request, however many procedures it names), and leaving out what the browser
 * served from its cache:
 * - what the app served beyond what the browsers saw is the invocation's excess. Excess on a
 *   route some member's bound holds is shared across the invocation's members (a `node:http`
 *   POST from the test's own process); excess on anything else is `served_unexplained`;
 * - the app serving fewer than the browsers saw is a contradiction: the log missed a request;
 * - a lost or uncounted log, and the app rewriting its build, refuse.
 *
 * The HAR never widens a bound: attribution only ever refuses.
 */
import { surfaceMeetsFetched } from "../../reach/match";
import type { QualificationCause, TestBound } from "./bound-types";
import type { RequestLine, RequestLog } from "./request-log";

export interface AttemptRequests {
  run: string;
  retry: number;
  bound: TestBound;
  /** Every own-host request in the attempt's HAR, one per physical request, its path without the query. */
  requests: Array<{ path: string; cached?: boolean }>;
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
  buildId: string;
  invocations: InvocationInput[];
  /** Requests checked, at most, before attribution refuses rather than answer half-checked. */
  budget?: number;
}

export interface AttributionResult {
  qualification: { cause: QualificationCause | null; run: string | null; route: string | null };
  invocations: Array<{ runs: string[]; excess: string[]; servedUnexplained: boolean }>;
}

/** Enough for Peeps' suite in one invocation; the caller's 5 s clock is the other bound. */
export const ATTRIBUTION_BUDGET = 500_000;

const NEXT_DATA = /^\/_next\/data\/([^/]+)\/(.*)\.json$/;

/** The page a request is for: Next's data requests as their page; null for one that is no page. */
function pageOf(path: string, buildId: string, staticAssets: ReadonlySet<string>): string | "static" | null {
  // Static assets and `next/image` are never a route (BUILD-PLAN §10): their change evidence is their own.
  if (staticAssets.has(path) || path.startsWith("/_next/static/") || path === "/_next/image") return "static";
  const data = NEXT_DATA.exec(path);
  if (data) return data[1] === buildId ? (data[2] === "index" ? "/" : `/${data[2]}`) : null;
  // No blanket `/_next/`: anything else under it resolves to no page the bound can name.
  if (path === "/_next" || path.startsWith("/_next/")) return null;
  return path;
}

const covers = (bound: TestBound, page: string) => bound.state !== "verified" || bound.routes.some((route) => surfaceMeetsFetched(route, page));

export function attribute(input: AttributionInput): AttributionResult {
  const budget = input.budget ?? ATTRIBUTION_BUDGET;
  let spent = 0;
  let qualification: AttributionResult["qualification"] = { cause: null, run: null, route: null };
  const refuse = (cause: QualificationCause, run: string | null = null, route: string | null = null) => {
    if (qualification.cause === null) qualification = { cause, run, route };
  };
  const invocations: AttributionResult["invocations"] = [];
  for (const invocation of input.invocations) {
    const runs = [...new Set(invocation.attempts.map((a) => a.run))].sort();
    if (invocation.buildChanged) refuse("build_changed");
    if (invocation.log.state === "request_log_lost") refuse("request_log_lost");
    if (invocation.log.state === "transport_uncounted") refuse("transport_uncounted");
    // Each attempt's own requests, against its own bound: a retry's are its own.
    const seen = new Map<string, number>();
    for (const attempt of [...invocation.attempts].sort((a, b) => (a.run < b.run ? -1 : a.run > b.run ? 1 : a.retry - b.retry))) {
      for (const request of attempt.requests) {
        if (++spent > budget) refuse("closure_over_budget");
        if (request.cached) continue;
        seen.set(request.path, (seen.get(request.path) ?? 0) + 1);
        const page = pageOf(request.path, input.buildId, input.staticAssets);
        if (page === "static") continue;
        if (page === null || !covers(attempt.bound, page)) refuse("route_unexplained", attempt.run, request.path);
      }
    }
    // What the app served, physical request by physical request.
    const served = new Map<string, number>();
    for (const l of invocation.log.lines as RequestLine[]) {
      if (++spent > budget) refuse("closure_over_budget");
      served.set(l.path, (served.get(l.path) ?? 0) + 1);
    }
    const excess = new Set<string>();
    let servedUnexplained = false;
    if (invocation.log.state === "ok") {
      for (const [path, count] of seen) {
        // Served fewer than the browsers saw: the log missed a request.
        if ((served.get(path) ?? 0) < count) refuse("served_unexplained", null, path);
      }
      for (const [path, count] of served) {
        if (count <= (seen.get(path) ?? 0)) continue;
        const page = pageOf(path, input.buildId, input.staticAssets);
        if (page === "static") continue;
        const route = page === null ? null : input.routes.find((r) => surfaceMeetsFetched(r, page));
        // Excess on a route some member can observe is shared across them; anything else is unexplained.
        if (page !== null && route && invocation.attempts.some((a) => covers(a.bound, page))) excess.add(route);
        else {
          servedUnexplained = true;
          refuse("served_unexplained", null, path);
        }
      }
    }
    invocations.push({ runs, excess: [...excess].sort(), servedUnexplained });
  }
  return { qualification, invocations };
}

/** What the recording gathered, as attribution reads it (A4 wiring). */
export interface GatheredAttribution {
  invocations: Array<{ log: RequestLog | null; tests: string[]; buildChanged: boolean }>;
  /** The reporter's attempt records: each with its run, retry and physical HAR requests. */
  records: Array<{ testId: string; runId: string; retry: number; har: { requests?: Array<{ path: string; cached?: boolean }> } | null }>;
  /** Each test's bound (A5, A6) by Playwright's test id; a test with none is all-routes. */
  bounds: ReadonlyMap<string, TestBound>;
  routes: string[];
  staticAssets: ReadonlySet<string>;
  buildId: string;
}

const LOST: RequestLog = { state: "request_log_lost", lines: [], probes: 0, inFlight: 0, overflow: false };

export function attributionInputOf(gathered: GatheredAttribution): AttributionInput {
  return {
    routes: gathered.routes,
    staticAssets: gathered.staticAssets,
    buildId: gathered.buildId,
    invocations: gathered.invocations.map((invocation) => {
      const tests = new Set(invocation.tests);
      return {
        log: invocation.log ?? LOST,
        buildChanged: invocation.buildChanged,
        attempts: gathered.records
          .filter((record) => tests.has(record.testId))
          .map((record) => ({
            run: record.runId,
            retry: record.retry,
            bound: gathered.bounds.get(record.testId) ?? { state: "all_routes" as const, cause: "address" as const },
            requests: record.har?.requests ?? [],
          })),
      };
    }),
  };
}

/** What attribution found, for the job's log: each invocation's excess, and why it refuses if it does. */
export function attributionLines(result: AttributionResult): string[] {
  const lines = result.invocations.map((invocation, i) => `invocation ${i + 1}: excess ${invocation.excess.length > 0 ? invocation.excess.join(", ") : "none"}, served unexplained: ${invocation.servedUnexplained ? "yes" : "no"}`);
  const { cause, run, route } = result.qualification;
  lines.push(cause === null ? "attribution: every request is in its test's bound" : `attribution refuses: ${cause}${run ? ` (run ${run})` : ""}${route ? ` at ${route}` : ""}`);
  return lines;
}
