/** Per-attempt isolation evidence from the app's request log and the reporter's attempt times (PQA-3201 A11). */
import { test } from "node:test";
import assert from "node:assert/strict";

import { attemptIsolation, isolationNeeded, type AttemptWindow } from "../src/evidence/server/isolation";
import type { RequestLine, RequestLog } from "../src/evidence/server/request-log";

const RESET = "/api/bench/test-reset";
const ALL = ["reset_first", "teardown_verified", "work_drained", "non_overlapping"];

const attempt = (testId: string, beginMs: number, endMs: number, over: Partial<AttemptWindow> = {}): AttemptWindow => ({ testId, retry: 0, repeatEachIndex: 0, beginMs, endMs, status: "passed", ...over });
let seq = 0;
/** A request line; the reset path is a POST unless told otherwise. */
const line = (path: string, startMs: number, endMs: number | null, status: number | null = 200, over: Partial<RequestLine> = {}): RequestLine => ({
  pid: 1,
  seq: seq++,
  method: path === RESET ? "POST" : "GET",
  path,
  forwarded: null,
  status,
  startMs,
  endMs,
  ...over,
});
const log = (lines: RequestLine[], state: RequestLog["state"] = "ok"): RequestLog => ({ state, lines: [...lines].sort((a, b) => a.startMs - b.startMs || a.pid - b.pid || a.seq - b.seq), probes: 0, inFlight: 0, overflow: false });
const flags = (out: ReturnType<typeof attemptIsolation>) => Object.fromEntries(out.map((a) => [`${a.testId}#${a.retry}`, a.flags]));

/** Two attempts, each resetting first and finishing its requests before the next reset. */
const clean = () => ({
  attempts: [attempt("a", 100, 200), attempt("b", 300, 400)],
  lines: [line(RESET, 101, 105), line("/c/x", 110, 150), line(RESET, 301, 305), line("/c/y", 310, 350)],
});

test("a clean pair of attempts: every bit set", () => {
  const { attempts, lines } = clean();
  assert.deepEqual(flags(attemptIsolation(attempts, log(lines), { resetPath: RESET, workers: 1 })), { "a#0": ALL, "b#0": ALL });
});

test("a reset as the attempt's second request doesn't count", () => {
  const out = attemptIsolation([attempt("a", 100, 200)], log([line("/c/x", 101, 102), line(RESET, 103, 104)]), { resetPath: RESET, workers: 1 });
  assert.deepEqual(out[0]!.flags, ["teardown_verified", "work_drained", "non_overlapping"]);
});

test("a 404 reset doesn't count", () => {
  const out = attemptIsolation([attempt("a", 100, 200)], log([line(RESET, 101, 102, 404)]), { resetPath: RESET, workers: 1 });
  assert.equal(out[0]!.flags.includes("reset_first"), false);
});

test("a late request from the previous attempt: that attempt's work isn't drained; the next still reset first", () => {
  const { attempts, lines } = clean();
  const out = flags(attemptIsolation(attempts, log([...lines, line("/c/slow", 150, 320)]), { resetPath: RESET, workers: 1 }));
  assert.deepEqual(out["a#0"], ["reset_first", "teardown_verified", "non_overlapping"]);
  assert.deepEqual(out["b#0"], ALL);
});

test("a reset 200 inside the wrong attempt's window doesn't count for the next attempt", () => {
  // b's reset started while a was still running: it is a's second request, and b's window opens on its own page load.
  const attempts = [attempt("a", 100, 200), attempt("b", 300, 400)];
  const lines = [line(RESET, 101, 105), line(RESET, 190, 195), line("/c/y", 310, 350)];
  const out = flags(attemptIsolation(attempts, log(lines), { resetPath: RESET, workers: 1 }));
  assert.equal(out["b#0"]!.includes("reset_first"), false);
  assert.equal(out["a#0"]!.includes("reset_first"), true);
});

test("a context left open: its request after the attempt ended, before the next reset, fails teardown", () => {
  const { attempts, lines } = clean();
  const out = flags(attemptIsolation(attempts, log([...lines, line("/c/x", 250, 260)]), { resetPath: RESET, workers: 1 }));
  assert.equal(out["a#0"]!.includes("teardown_verified"), false);
  assert.deepEqual(out["b#0"], ALL);
});

test("a context closed while its server work survives: teardown verified, work not drained", () => {
  const { attempts, lines } = clean();
  const out = flags(attemptIsolation(attempts, log([...lines, line("/c/held", 190, null, null)]), { resetPath: RESET, workers: 1 }));
  assert.deepEqual(out["a#0"], ["reset_first", "teardown_verified", "non_overlapping"]);
});

test("late work confined to the dropped store keeps the attempt drained", () => {
  const { attempts, lines } = clean();
  const out = flags(attemptIsolation(attempts, log([...lines, line("/c/cleanup/shared-draft/save", 190, 330)]), { resetPath: RESET, workers: 1, confined: (l) => l.path === "/c/cleanup/shared-draft/save" }));
  assert.deepEqual(out["a#0"], ALL);
});

test("the last attempt: a request still in flight when the log was written isn't drained", () => {
  const out = attemptIsolation([attempt("a", 100, 200)], log([line(RESET, 101, 102), line("/c/x", 150, null, null)]), { resetPath: RESET, workers: 1 });
  assert.deepEqual(out[0]!.flags, ["reset_first", "teardown_verified", "non_overlapping"]);
});

test("one worker runs one attempt at a time: windows that seem to overlap are a late end, clamped, so each attempt stays non-overlapping", () => {
  // The bit's evidence is the one worker (FINAL §3.3 point 2) and each attempt's worker start; with more workers every bit is clear.
  const out = flags(attemptIsolation([attempt("a", 100, 300), attempt("b", 200, 400)], log([line(RESET, 101, 102), line(RESET, 201, 202)]), { resetPath: RESET, workers: 1 }));
  assert.equal(out["a#0"]!.includes("non_overlapping"), true);
  assert.equal(out["b#0"]!.includes("non_overlapping"), true);
});

test("a missing server log clears every bit", () => {
  const { attempts, lines } = clean();
  for (const state of ["request_log_lost", "transport_uncounted"] as const) {
    assert.deepEqual(flags(attemptIsolation(attempts, log(lines, state), { resetPath: RESET, workers: 1 })), { "a#0": [], "b#0": [] }, state);
  }
});

test("more than one worker, or a worker count the config doesn't give, clears every bit", () => {
  const { attempts, lines } = clean();
  for (const workers of [2, null]) assert.deepEqual(flags(attemptIsolation(attempts, log(lines), { resetPath: RESET, workers })), { "a#0": [], "b#0": [] }, String(workers));
});

test("a skipped attempt never ran the fixture: it gets no record", () => {
  const { attempts, lines } = clean();
  const out = attemptIsolation([...attempts, attempt("s", 450, 451, { status: "skipped" })], log(lines), { resetPath: RESET, workers: 1 });
  assert.deepEqual(out.map((a) => a.testId), ["a", "b"]);
});

test("attempts are keyed by retry and repeat: a retry of the same test is its own attempt", () => {
  const attempts = [attempt("a", 100, 200), attempt("a", 300, 400, { retry: 1 })];
  // The first try's first request is a page load, not the reset; the retry resets first.
  const lines = [line("/c/x", 100, 103), line(RESET, 101, 105), line(RESET, 301, 305)];
  const out = attemptIsolation(attempts, log(lines), { resetPath: RESET, workers: 1 });
  assert.deepEqual(out.map((a) => [a.retry, a.repeatEachIndex, a.flags.includes("reset_first")]), [[0, 0, false], [1, 0, true]]);
});

test("bits are needed only for a targeted run on codec 3 with the app given; a run that fell back to the full suite needs none", () => {
  const base = { codecVersion: 3, appGiven: true, targeted: true, ranFullSuite: false };
  assert.equal(isolationNeeded(base), true);
  assert.equal(isolationNeeded({ ...base, ranFullSuite: true }), false);
  assert.equal(isolationNeeded({ ...base, codecVersion: 2 }), false);
  assert.equal(isolationNeeded({ ...base, appGiven: false }), false);
  assert.equal(isolationNeeded({ ...base, targeted: false }), false);
});

test("attempt records become windows; one with no begin time has no window and gets no record", async () => {
  const { windowsOf } = await import("../src/evidence/server/isolation");
  const records = [
    { testId: "a", runId: "r", retry: 0, passed: true, har: null, repeatEachIndex: 1, status: "passed", beginMs: 100, endMs: 200 },
    { testId: "b", runId: "r", retry: 0, passed: true, har: null, repeatEachIndex: 0, status: "passed", beginMs: null, endMs: 300 },
    { testId: "c", runId: "r", retry: 0, passed: true, har: null },
  ];
  assert.deepEqual(windowsOf(records), [{ testId: "a", retry: 0, repeatEachIndex: 1, beginMs: 100, endMs: 200, status: "passed" }]);
});

test("the reset is a POST: a GET to its path that answers 200 doesn't count", () => {
  const out = attemptIsolation([attempt("a", 100, 200)], log([line(RESET, 101, 102, 200, { method: "GET" })]), { resetPath: RESET, workers: 1 });
  assert.equal(out[0]!.flags.includes("reset_first"), false);
});

test("first by each process's own order: in one millisecond, one process's sequence decides; two processes tie, and a tie proves nothing", () => {
  const sameProcess = [line(RESET, 101, 105, 200, { pid: 7, seq: 10 }), line("/c/x", 101, 103, 200, { pid: 7, seq: 11 })];
  assert.equal(attemptIsolation([attempt("a", 100, 200)], log(sameProcess), { resetPath: RESET, workers: 1 })[0]!.flags.includes("reset_first"), true);
  const reversed = [line(RESET, 101, 105, 200, { pid: 7, seq: 11 }), line("/c/x", 101, 103, 200, { pid: 7, seq: 10 })];
  assert.equal(attemptIsolation([attempt("a", 100, 200)], log(reversed), { resetPath: RESET, workers: 1 })[0]!.flags.includes("reset_first"), false);
  const twoProcesses = [line(RESET, 101, 105, 200, { pid: 7, seq: 1 }), line("/c/x", 101, 103, 200, { pid: 8, seq: 1 })];
  assert.equal(attemptIsolation([attempt("a", 100, 200)], log(twoProcesses), { resetPath: RESET, workers: 1 })[0]!.flags.includes("reset_first"), false);
});

test("the runner hears of a test late: the attempt begins when its worker started it, and a lagging end stops where the next attempt began", async () => {
  const { windowsOf } = await import("../src/evidence/server/isolation");
  // The bench, measured: the second test's reset reached the app 2 ms before the runner stamped that test's begin.
  const records = [
    { testId: "a", runId: "r", retry: 0, passed: true, har: null, repeatEachIndex: 0, status: "passed", workerStartMs: 100, beginMs: 102, endMs: 254 },
    { testId: "b", runId: "r", retry: 0, passed: true, har: null, repeatEachIndex: 0, status: "passed", workerStartMs: 250, beginMs: 259, endMs: 400 },
  ];
  const windows = windowsOf(records);
  assert.deepEqual(windows.map((w) => [w.beginMs, w.endMs]), [[100, 254], [250, 400]]);
  const lines = [line(RESET, 101, 102), line("/c/x", 200, 248), line(RESET, 257, 258), line("/c/y", 300, 350)];
  assert.deepEqual(flags(attemptIsolation(windows, log(lines), { resetPath: RESET, workers: 1 })), { "a#0": ALL, "b#0": ALL });
});

test("a route id meets a request's path as A2 writes it: `:id` one segment, `*` one or more, `**` none or more", async () => {
  const { routeMeetsPath } = await import("../src/evidence/server/isolation");
  assert.equal(routeMeetsPath("route:/c/cleanup/shared-draft/save", "/c/cleanup/shared-draft/save"), true);
  assert.equal(routeMeetsPath("route:/d/todo/task/:id", "/d/todo/task/7"), true);
  assert.equal(routeMeetsPath("route:/d/todo/task/:id", "/d/todo/task/7/rename"), false);
  assert.equal(routeMeetsPath("route:/c/*", "/c/timing/fleet-status"), true);
  assert.equal(routeMeetsPath("route:/c/*", "/c"), false);
  assert.equal(routeMeetsPath("route:/docs/**", "/docs"), true);
  assert.equal(routeMeetsPath("route:/a%20b", "/a b"), true);
});

test("late work is confined when every route the request can reach writes only process stores, which the reset drops, and trips no guard", async () => {
  const { confinedBy } = await import("../src/evidence/server/isolation");
  const states = [
    { route: "route:/c/cleanup/shared-draft/save", stores: [{ id: "store:process:draft", access: "writer" as const }], guards: [] },
    { route: "route:/api/orders", stores: [{ id: "store:db", access: "writer" as const }], guards: [] },
    { route: "route:/api/late", stores: [{ id: "store:process:x", access: "writer" as const }], guards: ["late_store_take" as const] },
    { route: "route:/api/:name", stores: [{ id: "store:process:y", access: "writer" as const }], guards: [] },
    { route: "route:/api/held", stores: [], guards: [] },
  ];
  const confined = confinedBy(states);
  const at = (path: string) => confined(line(path, 100, 300));
  assert.equal(at("/c/cleanup/shared-draft/save"), true);
  assert.equal(at("/api/orders"), false, "a database write outlives the reset");
  // Both routes could take it: one takes its store late, so neither proves anything.
  assert.equal(at("/api/late"), false);
  assert.equal(at("/api/held"), true);
  assert.equal(at("/nowhere"), false, "a request no route explains");
  assert.equal(confinedBy(null)(line("/c/cleanup/shared-draft/save", 100, 300)), false, "no states, nothing proved");
});

// BUILD-PLAN §10 (membership vs value): a late first-use registration is no late take, but work
// still running after the attempt can then put its key back into the registry after the next
// test's reset: a membership write the reset didn't isolate, so it isn't confined.
test("late work that may register a store key after an await is not confined, though it only reads the value", async () => {
  const { confinedBy } = await import("../src/evidence/server/isolation");
  const confined = confinedBy([
    { route: "route:/c/forms/signup", stores: [{ id: "store:process:variant-override", access: "registers" as const }], guards: [], lateRegistration: true },
    { route: "route:/c/forms/early", stores: [{ id: "store:process:variant-override", access: "registers" as const }], guards: [] },
  ]);
  assert.equal(confined(line("/c/forms/signup", 100, 300)), false);
  assert.equal(confined(line("/c/forms/early", 100, 300)), true, "a registration made before its first await happened inside the attempt");
});

test("through the live path: a late-registering route's state from the enrichment leaves its late work unconfined", async () => {
  const { confinedBy } = await import("../src/evidence/server/isolation");
  const { routeStatesUnder } = await import("../src/evidence/enrich");
  const { BENCH, sourceTree } = await import("./support/store-tree");
  const page = `import { resolveVariant } from "@/lib/variant";\nexport default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {\n  const sp = await searchParams;\n  return <p>{await resolveVariant(sp, ["a"])}</p>;\n}\n`;
  const states = routeStatesUnder(
    { routes: [{ id: "route:/c/forms/signup", closure: ["file:app/c/forms/signup/page.tsx"], outputs: [], consumers: [], flags: [] }], admission: [], closureBudgetExceeded: false, unplaced: [] },
    sourceTree({ ...BENCH, "app/c/forms/signup/page.tsx": page }),
    () => false,
  );
  assert.equal(confinedBy(states)(line("/c/forms/signup", 100, 300)), false);
});
