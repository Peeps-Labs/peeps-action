/**
 * The HAR as a check, never a bound (PQA-3201 A4, FINAL §3.2): what each attempt requested
 * against what it could observe, and what the app served against what the browsers saw.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { attribute, attributionInputOf, type AttributionInput, type InvocationInput } from "../src/evidence/server/attribution";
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
        attempts: [{ run: "r1", retry: 0, complete: true, bound: verified("/api/bench/test-reset", "/a", "/b"), requests: [{ path: "/api/bench/test-reset", method: "POST" }, { path: "/a" }, { path: "/_next/static/chunks/app.js" }] }],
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
          { run: "r1", retry: 0, complete: true, bound: verified("/a", "/api/x"), requests: [{ path: "/a" }] },
          { run: "r2", retry: 0, complete: true, bound: verified("/b"), requests: [{ path: "/b" }] },
        ],
      },
    ]),
  );
  assert.equal(out.qualification.cause, null);
  assert.deepEqual(out.invocations[0], { runs: ["r1", "r2"], excess: ["/api/x"], servedUnexplained: false });
});

test("served fewer than the browsers saw is a contradiction: the log missed a request", () => {
  const out = attribute(
    input([{ log: { state: "ok", lines: [line("/a")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, complete: true, bound: verified("/a"), requests: [{ path: "/a" }, { path: "/a" }] }] }]),
  );
  assert.equal(out.qualification.cause, "served_unexplained");
});

test("a HAR request whose ingress is absent is a contradiction; one served from the browser's cache is not", () => {
  const missing = attribute(input([{ log: { state: "ok", lines: [], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, complete: true, bound: verified("/a"), requests: [{ path: "/a" }] }] }]));
  assert.equal(missing.qualification.cause, "served_unexplained");
  const cached = attribute(input([{ log: { state: "ok", lines: [], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, complete: true, bound: verified("/a"), requests: [{ path: "/a", cached: true }] }] }]));
  assert.equal(cached.qualification.cause, null);
});

test("served excess on a path that is no known route refuses (U_I is not empty)", () => {
  const out = attribute(input([{ log: { state: "ok", lines: [line("/a"), line("/nowhere")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, complete: true, bound: verified("/a"), requests: [{ path: "/a" }] }] }]));
  assert.deepEqual(out.qualification, { cause: "served_unexplained", run: null, route: "/nowhere" });
  assert.equal(out.invocations[0]!.servedUnexplained, true);
});

test("a request outside the test's bound is route_unexplained, naming the test and the route; the HAR never widens the bound", () => {
  const out = attribute(input([{ log: { state: "ok", lines: [line("/a"), line("/c")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, complete: true, bound: verified("/a"), requests: [{ path: "/a" }, { path: "/c" }] }] }]));
  assert.deepEqual(out.qualification, { cause: "route_unexplained", run: "r1", route: "/c" });
});

test("the /A-taken branch against a bound holding /A and /B is fine; /C is a contradiction", () => {
  const bound = verified("/a", "/b");
  const ok = attribute(input([{ log: { state: "ok", lines: [line("/a")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, complete: true, bound, requests: [{ path: "/a" }] }] }]));
  assert.equal(ok.qualification.cause, null);
  const bad = attribute(input([{ log: { state: "ok", lines: [line("/c")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, complete: true, bound, requests: [{ path: "/c" }] }] }]));
  assert.equal(bad.qualification.cause, "route_unexplained");
});

test("a retry whose second attempt requests another route is checked attempt by attempt", () => {
  const out = attribute(
    input([
      {
        log: { state: "ok", lines: [line("/a"), line("/c")], probes: 0, inFlight: 0, overflow: false },
        attempts: [
          { run: "r1", retry: 0, complete: true, bound: verified("/a"), requests: [{ path: "/a" }] },
          { run: "r1", retry: 1, complete: true, bound: verified("/a"), requests: [{ path: "/c" }] },
        ],
      },
    ]),
  );
  assert.deepEqual(out.qualification, { cause: "route_unexplained", run: "r1", route: "/c" });
});

test("dynamic Next data reads as its page; static assets and next/image are no route; any other /_next/ request refuses (BUILD-PLAN §10)", () => {
  const data = attribute(
    input([{ log: { state: "ok", lines: [line("/_next/data/B1/a.json")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, complete: true, bound: verified("/a"), requests: [{ path: "/_next/data/B1/a.json" }] }] }]),
  );
  assert.equal(data.qualification.cause, null);
  const image = attribute(
    input([{ log: { state: "ok", lines: [line("/_next/image")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, complete: true, bound: verified("/a"), requests: [{ path: "/_next/image" }] }] }]),
  );
  assert.equal(image.qualification.cause, null);
  const anyStatic = attribute(
    input([{ log: { state: "ok", lines: [line("/_next/static/chunks/other.js")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, complete: true, bound: verified("/a"), requests: [{ path: "/_next/static/chunks/other.js" }] }] }]),
  );
  assert.equal(anyStatic.qualification.cause, null);
  const other = attribute(
    input([{ log: { state: "ok", lines: [line("/_next/webpack-hmr")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, complete: true, bound: verified("/a"), requests: [{ path: "/_next/webpack-hmr" }] }] }]),
  );
  assert.deepEqual(other.qualification, { cause: "route_unexplained", run: "r1", route: "/_next/webpack-hmr" });
});

test("two workers' attempts give the same bounds: attribution never changes a bound, only refuses", () => {
  const one = attribute(input([{ log: { state: "ok", lines: [line("/a"), line("/b")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, complete: true, bound: verified("/a"), requests: [{ path: "/a" }] }, { run: "r2", retry: 0, complete: true, bound: verified("/b"), requests: [{ path: "/b" }] }] }]));
  const two = attribute(input([{ log: { state: "ok", lines: [line("/b"), line("/a")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r2", retry: 0, complete: true, bound: verified("/b"), requests: [{ path: "/b" }] }, { run: "r1", retry: 0, complete: true, bound: verified("/a"), requests: [{ path: "/a" }] }] }]));
  assert.deepEqual(one, two);
});

test("an all-routes test observes anything, and the excess beside it is explained", () => {
  const out = attribute(input([{ log: { state: "ok", lines: [line("/c"), line("/d/7")], probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, complete: true, bound: { state: "all_routes", cause: "script" }, requests: [{ path: "/c" }] }] }]));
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
  const out = attribute(input([{ log: { state: "ok", lines: many, probes: 0, inFlight: 0, overflow: false }, attempts: [{ run: "r1", retry: 0, complete: true, bound: verified("/d/:id"), requests: many.map((l) => ({ path: l.path })) }] }], { budget: 10 }));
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
    boundFor: (record) => (record.testId === "t1" ? verified("/a", "/b") : undefined),
    routes: ROUTES,
    staticAssets: STATIC,
    buildId: "B1",
  });
  assert.deepEqual(input.invocations[0]!.attempts, [
    { run: "r1", retry: 0, bound: verified("/a", "/b"), requests: [{ path: "/a" }, { path: "/_next/static/x.js", cached: true }], complete: true },
    // No HAR: incomplete, so the recording refuses; no bound read: all-routes.
    { run: "r2", retry: 0, bound: { state: "all_routes", cause: "address" }, requests: [], complete: false },
  ]);
  // A log the invocation never got reads lost.
  assert.equal(input.invocations[1]!.log.state, "request_log_lost");
  assert.equal(input.invocations[1]!.buildChanged, true);
  const lines = attributionLines(attribute(input));
  assert.deepEqual(lines, ["invocation 1: excess /b, served unexplained: no", "invocation 2: excess none, served unexplained: no", "attribution refuses: exact_base_incomplete (run r2)"]);
});

// ---- review fixes (sol 11–18, opus A4-1..A4-6) ----

const ok = (lines: RequestLine[]) => ({ state: "ok" as const, lines, probes: 0, inFlight: 0, overflow: false });
const att = (run: string, bound: ReturnType<typeof verified> | { state: "all_routes"; cause: "script" }, requests: Array<{ path: string; method?: string; cached?: boolean }>, complete = true) => ({ run, retry: 0, bound, requests, complete });

test("an attempt with no HAR, or a partial one, refuses the recording: the check can't pass vacuously (opus A4-1, sol 11)", () => {
  for (const complete of [false]) {
    const out = attribute(input([{ log: ok([line("/a"), line("/b")]), attempts: [att("r1", verified("/a"), [], complete), att("r2", verified("/b"), [{ path: "/b" }])] }]));
    assert.deepEqual(out.qualification, { cause: "exact_base_incomplete", run: "r1", route: null });
  }
  // attributionInputOf: a record with no HAR is incomplete, not an empty list.
  const { attributionInputOf } = require("../src/evidence/server/attribution") as typeof import("../src/evidence/server/attribution");
  const built = attributionInputOf({ invocations: [{ log: ok([]), tests: ["t1", "t2"], buildChanged: false }], records: [{ testId: "t1", runId: "r1", retry: 0, har: null }, { testId: "t2", runId: "r2", retry: 0, har: { complete: false, requests: [] } }], boundFor: () => undefined, routes: ROUTES, staticAssets: STATIC, buildId: "B1" });
  assert.deepEqual(built.invocations[0]!.attempts.map((a) => a.complete), [false, false]);
});

test("excess is any known route the app served beyond the HAR, whatever the bounds; an all-routes member explains nothing (opus A4-2, FINAL)", () => {
  const shared = attribute(input([{ log: ok([line("/a"), line("/b", "POST")]), attempts: [att("r1", verified("/a"), [{ path: "/a" }])] }]));
  assert.equal(shared.qualification.cause, null, "a known route is shared excess, though no bound holds it");
  assert.deepEqual(shared.invocations[0]!.excess, ["/b"]);
  const unknown = attribute(input([{ log: ok([line("/c"), line("/nowhere")]), attempts: [att("r1", { state: "all_routes", cause: "script" }, [{ path: "/c" }])] }]));
  assert.deepEqual(unknown.qualification, { cause: "served_unexplained", run: null, route: "/nowhere" });
});

test("one normalisation for both sides: a trailing slash, the method kept (opus A4-3, sol 14)", () => {
  const slash = attribute(input([{ log: ok([line("/a/")]), attempts: [att("r1", verified("/a"), [{ path: "/a" }])] }]));
  assert.equal(slash.qualification.cause, null);
  const method = attribute(input([{ log: ok([line("/a", "POST")]), attempts: [att("r1", verified("/a"), [{ path: "/a", method: "GET" }])] }]));
  assert.equal(method.qualification.cause, "served_unexplained", "a GET the log never saw isn't cancelled by a POST to the same path");
});

test("public files, favicon and metadata are static; basePath is stripped (opus A4-4, §10)", () => {
  for (const path of ["/logo.svg", "/favicon.ico", "/robots.txt", "/sitemap.xml", "/manifest.webmanifest"]) {
    const out = attribute(input([{ log: ok([line(path)]), attempts: [att("r1", verified("/a"), [{ path }])] }], { publicFiles: new Set(["/logo.svg"]) }));
    assert.equal(out.qualification.cause, null, path);
  }
  const based = attribute(input([{ log: ok([line("/docs/a"), line("/docs/_next/static/chunks/app.js")]), attempts: [att("r1", verified("/a"), [{ path: "/docs/a" }, { path: "/docs/_next/static/chunks/app.js" }])] }], { basePath: "/docs" }));
  assert.equal(based.qualification.cause, null);
});

test("next/image of an own-host path is a request to that route; with no own-host url it is a static asset (§10 correction, sol 12)", () => {
  const own = attribute(input([{ log: ok([line("/_next/image?url=/api/x")]), attempts: [att("r1", verified("/a"), [{ path: "/_next/image?url=/api/x" }])] }]));
  assert.deepEqual(own.qualification, { cause: "route_unexplained", run: "r1", route: "/api/x" });
  const inBound = attribute(input([{ log: ok([line("/_next/image?url=/api/x")]), attempts: [att("r1", verified("/a", "/api/x"), [{ path: "/_next/image?url=/api/x" }])] }]));
  assert.equal(inBound.qualification.cause, null);
  const external = attribute(input([{ log: ok([line("/_next/image")]), attempts: [att("r1", verified("/a"), [{ path: "/_next/image" }])] }]));
  assert.equal(external.qualification.cause, null);
});

test("past its budget attribution stops, not only records it (sol 16, opus A4-6)", () => {
  const many = Array.from({ length: 50 }, (_, i) => line(`/d/${i}`));
  let reads = 0;
  const counted = many.map((l) => new Proxy(l, { get: (t, k) => (k === "path" && reads++, Reflect.get(t, k)) }));
  attribute(input([{ log: ok(counted), attempts: [att("r1", verified("/d/:id"), many.map((l) => ({ path: l.path })))] }], { budget: 10 }));
  assert.ok(reads <= 12, `${reads} log lines read past a budget of 10`);
});

test("the refusal log names a route pattern, never a raw token-bearing path (sol 18)", () => {
  const { attributionLines } = require("../src/evidence/server/attribution") as typeof import("../src/evidence/server/attribution");
  const out = attribute(input([{ log: ok([line("/d/sk_live_abcdef0123456789")]), attempts: [att("r1", verified("/a"), [{ path: "/d/sk_live_abcdef0123456789" }])] }]));
  const text = attributionLines(out, ROUTES).join("\n");
  assert.ok(!text.includes("sk_live"), text);
  assert.ok(text.includes("/d/:id"), text);
});

test("the caller's clock stops attribution part way, and it refuses (sol 16)", () => {
  const many = Array.from({ length: 5000 }, (_, i) => line(`/d/${i}`));
  let asked = 0;
  const out = attribute({ ...input([{ log: ok(many), attempts: [att("r1", verified("/d/:id"), many.map((l) => ({ path: l.path })))] }]), shouldStop: () => ++asked > 1 });
  assert.equal(out.qualification.cause, "closure_over_budget");
  assert.ok(asked <= 3, `asked ${asked}`);
});

test("an unplanned attempt is in its invocation as all-routes: its HAR is still checked, and a missing one refuses (review sol 11)", () => {
  const log = (paths: string[]) => ({ state: "complete" as const, lines: paths.map((p) => ({ method: "GET", path: p, status: 200 })), probes: 0, inFlight: 0, overflow: false });
  const gathered = (har: { complete: boolean; requests: Array<{ path: string }> } | null) => ({
    invocations: [{ log: log(["/a", "/b"]), tests: ["t1", "u1"], buildChanged: false }],
    records: [
      { testId: "t1", runId: "r1", retry: 0, har: { complete: true, requests: [{ path: "/a" }] } },
      { testId: "u1", runId: "", unplanned: true, retry: 0, har },
    ],
    boundFor: (record: { runId: string }) => (record.runId === "r1" ? { state: "verified" as const, routes: ["/a"] } : { state: "verified" as const, routes: [] }),
    routes: ["/a", "/b"],
    staticAssets: new Set<string>(),
    buildId: "b",
  });
  const ok = attribute(attributionInputOf(gathered({ complete: true, requests: [{ path: "/b" }] }) as never));
  assert.equal(ok.qualification.cause, null, JSON.stringify(ok.qualification));
  const missing = attribute(attributionInputOf(gathered(null) as never));
  assert.equal(missing.qualification.cause, "exact_base_incomplete");
});

test("the tests' bounds are read to the end before any test runs, never beside them (review sol 13)", async () => {
  const { boundsBeforeTests } = await import("../src/report");
  const order: string[] = [];
  const read = async () => {
    await new Promise((r) => setTimeout(r, 20));
    order.push("bounds read");
    return { byLocation: new Map(), routes: [] };
  };
  const pinned = await boundsBeforeTests(true, read);
  order.push("tests start");
  assert.deepEqual(order, ["bounds read", "tests start"]);
  assert.deepEqual(pinned, { bounds: { byLocation: new Map(), routes: [] } });
  assert.equal(await boundsBeforeTests(false, read), undefined);
});

test("the join is by where a test is written: every project's and repeat's attempt of one declaration finds its bound; two declarations on one line union, all-routes absorbing (review sol 15, opus A5-11)", async () => {
  const { unionBounds } = await import("../src/report");
  const byLocation = unionBounds([
    { file: "e2e/a.spec.ts", line: 3, bound: { state: "verified", routes: ["/a"] } },
    { file: "e2e/a.spec.ts", line: 3, bound: { state: "verified", routes: ["/b"] }, producers: ["lib/x.ts"] },
    { file: "e2e/a.spec.ts", line: 9, bound: { state: "verified", routes: ["/c"] } },
    { file: "e2e/a.spec.ts", line: 9, bound: { state: "all_routes", cause: "address" } },
  ]);
  assert.deepEqual(byLocation.get("e2e/a.spec.ts:3"), { bound: { state: "verified", routes: ["/a", "/b"] }, producers: ["lib/x.ts"] });
  assert.deepEqual(byLocation.get("e2e/a.spec.ts:9")?.bound, { state: "all_routes", cause: "address" });
  // Chromium's and Firefox's attempts of one declaration: different test ids, one location, one bound.
  const gathered = {
    invocations: [{ log: { state: "complete" as const, lines: [{ method: "GET", path: "/a", status: 200 }, { method: "GET", path: "/b", status: 200 }], probes: 0, inFlight: 0, overflow: false }, tests: ["chromium-id", "firefox-id"], buildChanged: false }],
    records: [
      { testId: "chromium-id", runId: "r1", retry: 0, file: "e2e/a.spec.ts", line: 3, har: { complete: true, requests: [{ path: "/a" }] } },
      { testId: "firefox-id", runId: "r2", retry: 0, file: "e2e/a.spec.ts", line: 3, har: { complete: true, requests: [{ path: "/b" }] } },
    ],
    boundFor: (record: { file?: string; line?: number }) => byLocation.get(`${record.file}:${record.line}`)?.bound,
    routes: ["/a", "/b", "/c"],
    staticAssets: new Set<string>(),
    buildId: "b",
  };
  assert.equal(attribute(attributionInputOf(gathered as never)).qualification.cause, null);
});

// ---------------------------------------------------------------------------
// Fable's final review (review-a3456-fable.md B8-B11): every probe is a test.
// ---------------------------------------------------------------------------

const okLog = (paths: string[]) => ({ state: "ok" as const, lines: paths.map((p, i) => ({ pid: 1, seq: i, method: "GET", path: p, forwarded: null, status: 200, startMs: 1, endMs: 2 })), probes: 0, inFlight: 0, overflow: false });
const fableBase = { routes: ["/a", "/b"], staticAssets: new Set(["/_next/static/media/photo.abc.png"]), buildId: "B" };

test("Fable B8: a cached request is still a page the test observed: checked against the bound, only not counted as served", () => {
  const out = attribute({ ...fableBase, invocations: [{ log: okLog([]), attempts: [{ run: "r1", retry: 0, complete: true, bound: { state: "verified", routes: ["/a"] }, requests: [{ path: "/b", cached: true }] }] }] } as never);
  assert.deepEqual(out.qualification, { cause: "route_unexplained", run: "r1", route: "/b" });
  const inBound = attribute({ ...fableBase, invocations: [{ log: okLog([]), attempts: [{ run: "r1", retry: 0, complete: true, bound: { state: "verified", routes: ["/b"] }, requests: [{ path: "/b", cached: true }] }] }] } as never);
  assert.equal(inBound.qualification.cause, null);
});

test("Fable B9: next/image of a static import, a public file, or a build chunk is static; of an own route, that route", () => {
  for (const p of ["/_next/image?url=/_next/static/media/photo.abc.png", "/_next/image?url=/logo.svg", "/_next/image?url=/_next/static/chunks/x.js"]) {
    const out = attribute({ ...fableBase, publicFiles: new Set(["/logo.svg"]), invocations: [{ log: okLog([p]), attempts: [{ run: "r1", retry: 0, complete: true, bound: { state: "verified", routes: ["/a"] }, requests: [{ path: p }] }] }] } as never);
    assert.equal(out.qualification.cause, null, `${p}: ${JSON.stringify(out.qualification)}`);
  }
  const route = attribute({ ...fableBase, invocations: [{ log: okLog(["/_next/image?url=/b"]), attempts: [{ run: "r1", retry: 0, complete: true, bound: { state: "verified", routes: ["/a"] }, requests: [{ path: "/_next/image?url=/b" }] }] }] } as never);
  assert.equal(route.qualification.route, "/b");
});

test("Fable B10: public files and basePath reach attribution through attributionInputOf", () => {
  const gathered = {
    invocations: [{ log: okLog(["/docs/a", "/docs/icons/x.png"]), tests: ["t1"], buildChanged: false }],
    records: [{ testId: "t1", runId: "r1", retry: 0, har: { complete: true, captured: true, requests: [{ path: "/docs/a" }, { path: "/docs/icons/x.png" }] } }],
    boundFor: () => ({ state: "verified" as const, routes: ["/a"] }),
    routes: ["/a"],
    staticAssets: new Set<string>(),
    buildId: "B",
    publicFiles: new Set(["/icons/x.png"]),
    basePath: "/docs",
  };
  assert.equal(attribute(attributionInputOf(gathered as never)).qualification.cause, null);
});

test("Fable B11: attribution reads the physical capture flag: a network-free attempt with a whole trace is complete; one with no trace refuses", () => {
  const gathered = (har: Record<string, unknown> | null) => ({
    invocations: [{ log: okLog([]), tests: ["t1"], buildChanged: false }],
    records: [{ testId: "t1", runId: "r1", retry: 0, har }],
    boundFor: () => ({ state: "verified" as const, routes: ["/a"] }),
    routes: ["/a"],
    staticAssets: new Set<string>(),
    buildId: "B",
  });
  // A passing test that made no own-host request: v2's footprint says incomplete (no paths), the capture is whole.
  assert.equal(attribute(attributionInputOf(gathered({ paths: [], complete: false, captured: true, requests: [] }) as never)).qualification.cause, null);
  assert.equal(attribute(attributionInputOf(gathered({ paths: [], complete: false, captured: false, requests: [] }) as never)).qualification.cause, "exact_base_incomplete");
  assert.equal(attribute(attributionInputOf(gathered(null) as never)).qualification.cause, "exact_base_incomplete");
});

test("Fable B10 wiring: the scanner names the app's public files, and the build's basePath is read from its routes manifest", async () => {
  const { testBoundsWithRoutes } = await import("../src/footprint/test-bound");
  const tree: Record<string, string> = { "app/x/page.tsx": "export default function P() { return null; }\n", "public/icons/x.png": "png", "e2e/a.spec.ts": 'import { test } from "@playwright/test";\ntest("a", async ({ page }) => { await page.goto("/x"); });\n' };
  const got = testBoundsWithRoutes({ files: Object.keys(tree), read: (f) => tree[f]!, specs: ["e2e/a.spec.ts"], appRoots: [""] });
  assert.deepEqual(got.publicFiles, ["/icons/x.png"]);
  const { basePathOf } = await import("../src/report");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const nodePath = await import("node:path");
  const dir = mkdtempSync(nodePath.join(tmpdir(), "peeps-next-"));
  writeFileSync(nodePath.join(dir, "routes-manifest.json"), JSON.stringify({ version: 3, basePath: "/docs" }));
  assert.equal(await basePathOf(dir), "/docs");
  assert.equal(await basePathOf(nodePath.join(dir, "missing")), "");
});

test("Fable re-check B10-R: next/image of an own route under a basePath is that route, on both sides (HAR capture and attribution)", async () => {
  const { footprintFromText } = await import("../src/footprint/rules");
  const fp = footprintFromText([{ network: [JSON.stringify({ type: "resource-snapshot", snapshot: { request: { url: "http://localhost:3000/base/_next/image?url=%2Fbase%2Fapi%2Fimg&w=64", method: "GET" }, response: { _transferSize: 10 } } })], actions: [] }], { baseUrls: ["http://localhost:3000"], origins: [] }) as { requests?: Array<{ path: string }> };
  assert.deepEqual(fp.requests?.map((r) => r.path), ["/base/_next/image?url=/base/api/img"]);
  const p = "/base/_next/image?url=%2Fbase%2Fapi%2Fimg&w=64";
  const out = attribute({ routes: ["/a", "/api/img"], staticAssets: new Set<string>(), buildId: "B", basePath: "/base", invocations: [{ log: okLog([p]), attempts: [{ run: "r1", retry: 0, complete: true, bound: { state: "verified", routes: ["/a"] }, requests: [{ path: p }] }] }] } as never);
  assert.deepEqual(out.qualification, { cause: "route_unexplained", run: "r1", route: "/api/img" });
});

test("a record says which recording invocation ran it: a setup test counted in two invocations is checked against each one's log with that invocation's record only (Fable B1)", async () => {
  const { attributionInputOf } = await import("../src/evidence/server/attribution");
  const rec = (invocation: number) => ({ testId: "x", runId: "", unplanned: true, retry: 0, invocation, har: { complete: true, captured: true, requests: [{ path: `/from-${invocation}` }] } });
  const log = { state: "ok" as const, lines: [], probes: 0, inFlight: 0, overflow: false };
  const input = attributionInputOf({ invocations: [{ log, tests: ["x"], buildChanged: false, index: 1 }, { log, tests: ["x"], buildChanged: false, index: 2 }], records: [rec(1), rec(2)], boundFor: () => undefined, routes: [], staticAssets: new Set(), buildId: "" } as never);
  assert.deepEqual(input.invocations.map((i) => i.attempts.map((a) => a.requests[0]!.path)), [["/from-1"], ["/from-2"]]);
});

// All_routes precision (i): an all-routes attempt's own-host requests are checked against the
// recorded routes as a verified bound's are against its bound; a miss refuses nothing, it says the
// member didn't land, so Peeps keeps it every-store.
test("each member says whether every own-host request of every attempt landed on a recorded route; static files land; a miss on an all-routes member refuses nothing", () => {
  const all = { state: "all_routes" as const, cause: "script" as const };
  const out = attribute(
    input([
      {
        log: ok([line("/a"), line("/d/7"), line("/nowhere"), line("/c"), line("/c"), line("/_next/static/chunks/app.js")]),
        attempts: [
          att("r1", all, [{ path: "/a" }, { path: "/d/7" }, { path: "/_next/static/chunks/app.js" }]),
          att("r2", all, [{ path: "/nowhere" }]),
          { ...att("r2", all, [{ path: "/c" }]), retry: 1 },
          att("r3", verified("/c"), [{ path: "/c" }]),
        ],
      },
    ]),
  );
  assert.deepEqual(out.landed, { r1: true, r2: false, r3: true });
  assert.deepEqual(out.qualification, { cause: null, run: null, route: null }, "an all-routes miss is no refusal");
  // A verified member's request outside its bound still refuses, as before.
  const outside = attribute(input([{ log: ok([line("/a")]), attempts: [att("r5", verified("/c"), [{ path: "/a" }])] }]));
  assert.equal(outside.qualification.cause, "route_unexplained");
});
