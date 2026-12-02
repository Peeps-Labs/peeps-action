/**
 * The HAR as a check, never a bound (PQA-3201 A4, FINAL §3.2): what each attempt requested
 * against what it could observe, and what the app served against what the browsers saw.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { attribute, type AttributionInput, type InvocationInput } from "../src/evidence/server/attribution";
import type { RequestLine } from "../src/evidence/server/request-log";

const ROUTES = ["/a", "/b", "/c", "/api/bench/test-reset", "/api/x", "/d/:id"];
const STATIC = new Set(["/_next/static/chunks/app.js", "/_next/static/css/app.css"]);

let seq = 0;
const line = (path: string, method = "GET"): RequestLine => ({ pid: 1, seq: seq++, method, path, forwarded: null, status: 200, startMs: seq, endMs: seq + 1 });

function input(invocations: InvocationInput[], extra: Partial<AttributionInput> = {}): AttributionInput {
  return { routes: ROUTES, staticAssets: STATIC, buildId: "B1", invocations, ...extra };
}

const verified = (...routes: string[]) => ({ state: "verified" as const, routes });

test("a clean invocation: every request in its bound, served equals what the browsers saw", () => {
  const out = attribute(
    input([
      {
        log: { state: "ok", lines: [line("/api/bench/test-reset", "POST"), line("/a"), line("/_next/static/chunks/app.js")], probes: 1, inFlight: 0, overflow: false },
        attempts: [{ run: "r1", retry: 0, bound: verified("/api/bench/test-reset", "/a", "/b"), requests: [{ path: "/api/bench/test-reset" }, { path: "/a" }, { path: "/_next/static/chunks/app.js" }] }],
      },
    ]),
  );
  assert.deepEqual(out.qualification, { cause: null, run: null, route: null });
  assert.deepEqual(out.invocations, [{ runs: ["r1"], excess: [], servedUnexplained: false }]);
});

test("excess the server took that no browser saw is shared within the invocation (a node:http POST)", () => {
  const out = attribute(
    input([
      {
        log: { state: "ok", lines: [line("/a"), line("/api/x", "POST"), line("/b")], probes: 0, inFlight: 0, overflow: false },
        attempts: [
          { run: "r1", retry: 0, bound: verified("/a", "/api/x"), requests: [{ path: "/a" }] },
          { run: "r2", retry: 0, bound: verified("/b"), requests: [{ path: "/b" }] },
        ],
      },
    ]),
  );
  assert.equal(out.qualification.cause, null);
  assert.deepEqual(out.invocations[0], { runs: ["r1", "r2"], excess: ["/api/x"], servedUnexplained: false });
});

test("served fewer than the browsers saw is a contradiction: the log missed a request", () => {
  const out = attribute(
    input([{ log: { state: "ok", lines: [line("/a")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, bound: verified("/a"), requests: [{ path: "/a" }, { path: "/a" }] }] }]),
  );
  assert.equal(out.qualification.cause, "served_unexplained");
});

test("a HAR request whose ingress is absent is a contradiction; one served from the browser's cache is not", () => {
  const missing = attribute(input([{ log: { state: "ok", lines: [], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, bound: verified("/a"), requests: [{ path: "/a" }] }] }]));
  assert.equal(missing.qualification.cause, "served_unexplained");
  const cached = attribute(input([{ log: { state: "ok", lines: [], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, bound: verified("/a"), requests: [{ path: "/a", cached: true }] }] }]));
  assert.equal(cached.qualification.cause, null);
});

test("served excess on a path no member's bound holds refuses (U_I is not empty)", () => {
  const out = attribute(input([{ log: { state: "ok", lines: [line("/a"), line("/c")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, bound: verified("/a"), requests: [{ path: "/a" }] }] }]));
  assert.deepEqual(out.qualification, { cause: "served_unexplained", run: null, route: "/c" });
  assert.equal(out.invocations[0]!.servedUnexplained, true);
});

test("a request outside the test's bound is route_unexplained, naming the test and the route; the HAR never widens the bound", () => {
  const out = attribute(input([{ log: { state: "ok", lines: [line("/a"), line("/c")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, bound: verified("/a"), requests: [{ path: "/a" }, { path: "/c" }] }] }]));
  assert.deepEqual(out.qualification, { cause: "route_unexplained", run: "r1", route: "/c" });
});

test("the /A-taken branch against a bound holding /A and /B is fine; /C is a contradiction", () => {
  const bound = verified("/a", "/b");
  const ok = attribute(input([{ log: { state: "ok", lines: [line("/a")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, bound, requests: [{ path: "/a" }] }] }]));
  assert.equal(ok.qualification.cause, null);
  const bad = attribute(input([{ log: { state: "ok", lines: [line("/c")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, bound, requests: [{ path: "/c" }] }] }]));
  assert.equal(bad.qualification.cause, "route_unexplained");
});

test("a retry whose second attempt requests another route is checked attempt by attempt", () => {
  const out = attribute(
    input([
      {
        log: { state: "ok", lines: [line("/a"), line("/c")], probes: 0, inFlight: 0, overflow: false },
        attempts: [
          { run: "r1", retry: 0, bound: verified("/a"), requests: [{ path: "/a" }] },
          { run: "r1", retry: 1, bound: verified("/a"), requests: [{ path: "/c" }] },
        ],
      },
    ]),
  );
  assert.deepEqual(out.qualification, { cause: "route_unexplained", run: "r1", route: "/c" });
});

test("dynamic Next data reads as its page; static assets and next/image are no route; any other /_next/ request refuses (BUILD-PLAN §10)", () => {
  const data = attribute(
    input([{ log: { state: "ok", lines: [line("/_next/data/B1/a.json")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, bound: verified("/a"), requests: [{ path: "/_next/data/B1/a.json" }] }] }]),
  );
  assert.equal(data.qualification.cause, null);
  const image = attribute(
    input([{ log: { state: "ok", lines: [line("/_next/image")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, bound: verified("/a"), requests: [{ path: "/_next/image" }] }] }]),
  );
  assert.equal(image.qualification.cause, null);
  const anyStatic = attribute(
    input([{ log: { state: "ok", lines: [line("/_next/static/chunks/other.js")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, bound: verified("/a"), requests: [{ path: "/_next/static/chunks/other.js" }] }] }]),
  );
  assert.equal(anyStatic.qualification.cause, null);
  const other = attribute(
    input([{ log: { state: "ok", lines: [line("/_next/webpack-hmr")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, bound: verified("/a"), requests: [{ path: "/_next/webpack-hmr" }] }] }]),
  );
  assert.deepEqual(other.qualification, { cause: "route_unexplained", run: "r1", route: "/_next/webpack-hmr" });
});

test("two workers' attempts give the same bounds: attribution never changes a bound, only refuses", () => {
  const one = attribute(input([{ log: { state: "ok", lines: [line("/a"), line("/b")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, bound: verified("/a"), requests: [{ path: "/a" }] }, { run: "r2", retry: 0, bound: verified("/b"), requests: [{ path: "/b" }] }] }]));
  const two = attribute(input([{ log: { state: "ok", lines: [line("/b"), line("/a")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r2", retry: 0, bound: verified("/b"), requests: [{ path: "/b" }] }, { run: "r1", retry: 0, bound: verified("/a"), requests: [{ path: "/a" }] }] }]));
  assert.deepEqual(one, two);
});

test("an all-routes test observes anything, and the excess beside it is explained", () => {
  const out = attribute(input([{ log: { state: "ok", lines: [line("/c"), line("/d/7")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, bound: { state: "all_routes", cause: "script" }, requests: [{ path: "/c" }] }] }]));
  assert.deepEqual(out.qualification.cause, null);
  assert.deepEqual(out.invocations[0]!.excess, ["/d/:id"]);
});

test("a lost or uncounted log, and build drift in an invocation (the last included), refuse", () => {
  const lost = attribute(input([{ log: { state: "request_log_lost", lines: [], probes: 0, inFlight: 0, overflow: false }, attempts: [] }]));
  assert.equal(lost.qualification.cause, "request_log_lost");
  const uncounted = attribute(input([{ log: { state: "transport_uncounted", lines: [], probes: 0, inFlight: 0, overflow: false }, attempts: [] }]));
  assert.equal(uncounted.qualification.cause, "transport_uncounted");
  const clean = { log: { state: "ok" as const, lines: [], probes: 0, inFlight: 0, overflow: false }, attempts: [] };
  const drift = attribute(input([clean, { ...clean, buildChanged: true }]));
  assert.equal(drift.qualification.cause, "build_changed");
});

test("past its budget, attribution refuses rather than answer half-checked", () => {
  const many = Array.from({ length: 50 }, (_, i) => line(`/d/${i}`));
  const out = attribute(input([{ log: { state: "ok", lines: many, probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, bound: verified("/d/:id"), requests: many.map((l) => ({ path: l.path })) }] }], { budget: 10 }));
  assert.equal(out.qualification.cause, "closure_over_budget");
});

test("attributionInputOf: each invocation's log and tests, each attempt's physical HAR requests and its test's bound, an unbounded test all-routes (A4 wiring)", async () => {
  const { attributionInputOf, attributionLines } = await import("../src/evidence/server/attribution");
  const records = [
    { testId: "t1", runId: "r1", retry: 0, passed: true, har: { paths: ["/a"], complete: true, requests: [{ path: "/a" }, { path: "/_next/static/x.js", cached: true }] } },
    { testId: "t2", runId: "r2", retry: 0, passed: true, har: null },
    { testId: "t3", runId: "r3", retry: 0, passed: true, har: { paths: [], complete: true } },
  ];
  const log = { state: "ok" as const, lines: [line("/a"), line("/b")], probes: 0, inFlight: 0, overflow: false };
  const input = attributionInputOf({
    invocations: [{ log, tests: ["t1", "t2"], buildChanged: false }, { log: null, tests: ["t3"], buildChanged: true }],
    records,
    bounds: new Map([["t1", verified("/a", "/b")]]),
    routes: ROUTES,
    staticAssets: STATIC,
    buildId: "B1",
  });
  assert.deepEqual(input.invocations[0]!.attempts, [
    { run: "r1", retry: 0, bound: verified("/a", "/b"), requests: [{ path: "/a" }, { path: "/_next/static/x.js", cached: true }] },
    // No HAR requests recorded: nothing to check, and no bound read: all-routes.
    { run: "r2", retry: 0, bound: { state: "all_routes", cause: "address" }, requests: [] },
  ]);
  // A log the invocation never got reads lost.
  assert.equal(input.invocations[1]!.log.state, "request_log_lost");
  assert.equal(input.invocations[1]!.buildChanged, true);
  const lines = attributionLines(attribute(input));
  assert.deepEqual(lines, ["invocation 1: excess /b, served unexplained: no", "invocation 2: excess none, served unexplained: no", "attribution refuses: build_changed"]);
});
