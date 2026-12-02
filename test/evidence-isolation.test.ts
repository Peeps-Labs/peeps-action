/** Per-attempt isolation evidence from the app's request log and the reporter's attempt times (PQA-3201 A11). */
import { test } from "node:test";
import assert from "node:assert/strict";

import { attemptIsolation, isolationNeeded, type AttemptWindow } from "../src/evidence/server/isolation";
import type { RequestLine, RequestLog } from "../src/evidence/server/request-log";

const RESET = "/api/bench/test-reset";
const ALL = ["reset_first", "teardown_verified", "work_drained", "non_overlapping"];

const attempt = (testId: string, beginMs: number, endMs: number, over: Partial<AttemptWindow> = {}): AttemptWindow => ({ testId, retry: 0, repeatEachIndex: 0, beginMs, endMs, status: "passed", parallelIndex: 0, ...over });
/** The proven facts a run's bits need beside the log: the reset route is a total reset, and the auto fixture closes what a test left open. */
const OPTS = { resetPath: RESET, workers: 1, resetIsTotal: true, teardownProven: true };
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
  assert.deepEqual(flags(attemptIsolation(attempts, log(lines), OPTS)), { "a#0": ALL, "b#0": ALL });
});

test("a reset as the attempt's second request doesn't count", () => {
  const out = attemptIsolation([attempt("a", 100, 200)], log([line("/c/x", 101, 102), line(RESET, 103, 104)]), OPTS);
  assert.deepEqual(out[0]!.flags, ["teardown_verified", "work_drained", "non_overlapping"]);
});

test("a 404 reset doesn't count", () => {
  const out = attemptIsolation([attempt("a", 100, 200)], log([line(RESET, 101, 102, 404)]), OPTS);
  assert.equal(out[0]!.flags.includes("reset_first"), false);
});

test("a late request from the previous attempt: that attempt's work isn't drained; the next still reset first", () => {
  const { attempts, lines } = clean();
  const out = flags(attemptIsolation(attempts, log([...lines, line("/c/slow", 150, 320)]), OPTS));
  assert.deepEqual(out["a#0"], ["reset_first", "teardown_verified", "non_overlapping"]);
  assert.deepEqual(out["b#0"], ALL);
});

test("a reset 200 inside the wrong attempt's window doesn't count for the next attempt", () => {
  // b's reset started while a was still running: it is a's second request, and b's window opens on its own page load.
  const attempts = [attempt("a", 100, 200), attempt("b", 300, 400)];
  const lines = [line(RESET, 101, 105), line(RESET, 190, 195), line("/c/y", 310, 350)];
  const out = flags(attemptIsolation(attempts, log(lines), OPTS));
  assert.equal(out["b#0"]!.includes("reset_first"), false);
  assert.equal(out["a#0"]!.includes("reset_first"), true);
});

test("a context left open: its request after the attempt ended, before the next reset, fails teardown", () => {
  const { attempts, lines } = clean();
  const out = flags(attemptIsolation(attempts, log([...lines, line("/c/x", 250, 260)]), OPTS));
  assert.equal(out["a#0"]!.includes("teardown_verified"), false);
  assert.deepEqual(out["b#0"], ALL);
});

test("a context closed while its server work survives: teardown verified, work not drained", () => {
  const { attempts, lines } = clean();
  const out = flags(attemptIsolation(attempts, log([...lines, line("/c/held", 190, null, null)]), OPTS));
  assert.deepEqual(out["a#0"], ["reset_first", "teardown_verified", "non_overlapping"]);
});

test("late work confined to the dropped store keeps the attempt drained", () => {
  const { attempts, lines } = clean();
  const out = flags(attemptIsolation(attempts, log([...lines, line("/c/cleanup/shared-draft/save", 190, 330)]), { ...OPTS, confined: (l) => l.path === "/c/cleanup/shared-draft/save" }));
  assert.deepEqual(out["a#0"], ALL);
});

test("the last attempt: a request still in flight when the log was written isn't drained", () => {
  const out = attemptIsolation([attempt("a", 100, 200)], log([line(RESET, 101, 102), line("/c/x", 150, null, null)]), OPTS);
  assert.deepEqual(out[0]!.flags, ["reset_first", "teardown_verified", "non_overlapping"]);
});

test("non_overlapping can fail: attempts whose worker-clock windows overlap lose it, and every request in the overlap is no one's", () => {
  const out = flags(attemptIsolation([attempt("a", 100, 300), attempt("b", 200, 400)], log([line(RESET, 101, 102), line(RESET, 201, 202)]), OPTS));
  assert.deepEqual(out["a#0"], []);
  assert.deepEqual(out["b#0"], []);
});

test("attempts on more than one worker slot clear every bit, whatever the config says", () => {
  const { attempts, lines } = clean();
  const out = flags(attemptIsolation([attempts[0]!, { ...attempts[1]!, parallelIndex: 1 }], log(lines), OPTS));
  assert.deepEqual(out, { "a#0": [], "b#0": [] });
  const unknown = flags(attemptIsolation([attempts[0]!, { ...attempts[1]!, parallelIndex: undefined }], log(lines), OPTS));
  assert.deepEqual(unknown, { "a#0": [], "b#0": [] });
});

test("a missing server log clears every bit", () => {
  const { attempts, lines } = clean();
  for (const state of ["request_log_lost", "transport_uncounted"] as const) {
    assert.deepEqual(flags(attemptIsolation(attempts, log(lines, state), OPTS)), { "a#0": [], "b#0": [] }, state);
  }
});

test("more than one worker, or a worker count the config doesn't give, clears every bit", () => {
  const { attempts, lines } = clean();
  for (const workers of [2, null]) assert.deepEqual(flags(attemptIsolation(attempts, log(lines), { ...OPTS, workers })), { "a#0": [], "b#0": [] }, String(workers));
});

test("an attempt Playwright skipped before it started (duration 0) never ran the fixture: it gets no record", () => {
  const { attempts, lines } = clean();
  const out = attemptIsolation([...attempts, attempt("s", 450, 450, { status: "skipped" })], log(lines), OPTS);
  assert.deepEqual(out.map((a) => a.testId), ["a", "b"]);
});

test("an attempt skipped part way (test.skip() in its body, after the fixture's reset) ran: it is an attempt like any other, with its own bits, and it bounds the one before (A12 review: Opus 4a, sol 1)", () => {
  const { attempts, lines } = clean();
  // b skips after its reset; a request a left running finishes after b's reset: a's work wasn't drained.
  const skippedB = attempt("b", 300, 320, { status: "skipped" });
  const out = attemptIsolation([attempts[0]!, skippedB], log([...lines.slice(0, 1), line("/c/x", 110, 302), lines[2]!]), OPTS);
  assert.deepEqual(flags(out), { "a#0": ["reset_first", "teardown_verified", "non_overlapping"], "b#0": ALL });
});

test("attempts are keyed by retry and repeat: a retry of the same test is its own attempt", () => {
  const attempts = [attempt("a", 100, 200), attempt("a", 300, 400, { retry: 1 })];
  // The first try's first request is a page load, not the reset; the retry resets first.
  const lines = [line("/c/x", 100, 103), line(RESET, 101, 105), line(RESET, 301, 305)];
  const out = attemptIsolation(attempts, log(lines), OPTS);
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
    { testId: "a", runId: "r", retry: 0, passed: true, har: null, repeatEachIndex: 1, status: "passed", workerStartMs: 100, workerEndMs: 200, parallelIndex: 0, beginMs: 101, endMs: 201 },
    { testId: "b", runId: "r", retry: 0, passed: true, har: null, repeatEachIndex: 0, status: "passed", beginMs: null, endMs: 300 },
    { testId: "c", runId: "r", retry: 0, passed: true, har: null },
  ];
  assert.deepEqual(windowsOf(records), [{ testId: "a", retry: 0, repeatEachIndex: 1, beginMs: 100, endMs: 200, status: "passed", parallelIndex: 0 }]);
});

test("the reset is a POST: a GET to its path that answers 200 doesn't count", () => {
  const out = attemptIsolation([attempt("a", 100, 200)], log([line(RESET, 101, 102, 200, { method: "GET" })]), OPTS);
  assert.equal(out[0]!.flags.includes("reset_first"), false);
});

test("first by each process's own order: in one millisecond, one process's sequence decides; two processes tie, and a tie proves nothing", () => {
  // (A request that started before the reset finished never counts: "the reset must finish before …".)
  // The reset answered within its millisecond, so the request after it in sequence started once it had finished.
  const sameProcess = [line(RESET, 101, 101, 200, { pid: 7, seq: 10 }), line("/c/x", 101, 103, 200, { pid: 7, seq: 11 })];
  assert.equal(attemptIsolation([attempt("a", 100, 200)], log(sameProcess), OPTS)[0]!.flags.includes("reset_first"), true);
  const reversed = [line(RESET, 101, 105, 200, { pid: 7, seq: 11 }), line("/c/x", 101, 103, 200, { pid: 7, seq: 10 })];
  assert.equal(attemptIsolation([attempt("a", 100, 200)], log(reversed), OPTS)[0]!.flags.includes("reset_first"), false);
  const twoProcesses = [line(RESET, 101, 105, 200, { pid: 7, seq: 1 }), line("/c/x", 101, 103, 200, { pid: 8, seq: 1 })];
  assert.equal(attemptIsolation([attempt("a", 100, 200)], log(twoProcesses), OPTS)[0]!.flags.includes("reset_first"), false);
});

test("the runner hears of a test late: an attempt's window is its worker's own start and end", async () => {
  const { windowsOf } = await import("../src/evidence/server/isolation");
  // The bench, measured: the second test's reset reached the app 2 ms before the runner stamped that test's begin.
  const records = [
    { testId: "a", runId: "r", retry: 0, passed: true, har: null, repeatEachIndex: 0, status: "passed", workerStartMs: 100, workerEndMs: 249, parallelIndex: 0, beginMs: 102, endMs: 254 },
    { testId: "b", runId: "r", retry: 0, passed: true, har: null, repeatEachIndex: 0, status: "passed", workerStartMs: 250, workerEndMs: 400, parallelIndex: 0, beginMs: 259, endMs: 401 },
  ];
  const windows = windowsOf(records);
  assert.deepEqual(windows.map((w) => [w.beginMs, w.endMs, w.parallelIndex]), [[100, 249, 0], [250, 400, 0]]);
  const lines = [line(RESET, 101, 102), line("/c/x", 200, 248), line(RESET, 257, 258), line("/c/y", 300, 350)];
  assert.deepEqual(flags(attemptIsolation(windows, log(lines), OPTS)), { "a#0": ALL, "b#0": ALL });
  // Without the worker's own end, the window can't be bounded: no window, no record.
  assert.deepEqual(windowsOf([{ ...records[0]!, workerEndMs: undefined }]), []);
});

// Review (sol 4, Opus A11-3/5): a reset counts only as a POST 200 to a route proven to be a total
// reset, that finished before anything else the attempt did.
test("the reset must finish before the attempt's next request starts", () => {
  const out = attemptIsolation([attempt("a", 100, 200)], log([line(RESET, 101, 120), line("/c/x", 110, 115)]), OPTS);
  assert.equal(out[0]!.flags.includes("reset_first"), false);
  const unfinished = attemptIsolation([attempt("a", 100, 200)], log([line(RESET, 101, null, null)]), OPTS);
  assert.equal(unfinished[0]!.flags.includes("reset_first"), false);
});

test("a reset route not proven to be a total reset sets no reset_first", () => {
  const { attempts, lines } = clean();
  for (const resetIsTotal of [false, undefined]) {
    const out = flags(attemptIsolation(attempts, log(lines), { ...OPTS, resetIsTotal }));
    assert.equal(out["a#0"]!.includes("reset_first"), false, String(resetIsTotal));
  }
});

// Review (sol 9): a reset in one process resets only that process's registry.
test("a reset is credited only in its own process: other work, or late work, in another process proves nothing", () => {
  const own = attemptIsolation([attempt("a", 100, 200)], log([line(RESET, 101, 105, 200, { pid: 1 }), line("/c/x", 110, 150, 200, { pid: 2 })]), OPTS);
  assert.equal(own[0]!.flags.includes("reset_first"), false);
  const { attempts, lines } = clean();
  const late = line("/c/cleanup/shared-draft/save", 190, 330, 200, { pid: 2 });
  const out = flags(attemptIsolation(attempts, log([...lines, late]), { ...OPTS, confined: () => true }));
  assert.equal(out["a#0"]!.includes("work_drained"), false);
});

// Review (sol 5): a disconnected response has an end but its handler may still run.
test("late work whose connection closed before its response finished isn't drained", () => {
  const { attempts, lines } = clean();
  const out = flags(attemptIsolation(attempts, log([...lines, line("/c/held", 150, 250, null)]), OPTS));
  assert.equal(out["a#0"]!.includes("work_drained"), false);
});

// Review (sol 5, Opus A11-1): a quiet gap alone doesn't prove contexts closed.
test("teardown_verified needs the auto fixture's proven teardown as well as a quiet gap", () => {
  const { attempts, lines } = clean();
  const out = flags(attemptIsolation(attempts, log(lines), { ...OPTS, teardownProven: false }));
  assert.equal(out["a#0"]!.includes("teardown_verified"), false);
  assert.equal(out["b#0"]!.includes("teardown_verified"), false);
});

// Review (sol 7): an invocation whose app the action can't prove it owned serves no bits.
test("lifecycle problems withhold every bit: another app already answering, a failed reset, an app that exited", async () => {
  const { ownedCleanly } = await import("../src/evidence/server/isolation");
  assert.equal(ownedCleanly([]), true);
  for (const problem of ["ready_before_start", "reset_failed", "app_exited", "not_ready", "killed"]) assert.equal(ownedCleanly([problem]), false, problem);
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
    { routes: [{ id: "route:/c/forms/signup", closure: ["file:app/c/forms/signup/page.tsx"], outputs: [], consumers: [], navigates: [], flags: [] }], admission: [], closureBudgetExceeded: false, unplaced: [] },
    sourceTree({ ...BENCH, "app/c/forms/signup/page.tsx": page }),
    () => false,
  );
  assert.equal(confinedBy(states)(line("/c/forms/signup", 100, 300)), false);
});

// Review (sol 4, Opus A11-3): the reset route's own head state proves it a total reset.
test("the reset route is a total reset only when its state says it calls the registry's reset; a login POST isn't", async () => {
  const { resetIsTotal } = await import("../src/evidence/server/isolation");
  const states = [
    { route: "route:/api/bench/test-reset", stores: [{ id: "store:process:*", access: "writer" as const }], guards: [], totalReset: true },
    { route: "route:/api/login", stores: [{ id: "store:db", access: "writer" as const }], guards: [] },
  ];
  assert.equal(resetIsTotal(states, RESET), true);
  assert.equal(resetIsTotal(states, "/api/login"), false);
  assert.equal(resetIsTotal(states, "/nowhere"), false, "no state proves nothing");
  assert.equal(resetIsTotal(null, RESET), false);
});

test("an unplanned attempt between two planned ones has its own window: its late work is checked, and charged to it", async () => {
  const { windowsOf } = await import("../src/evidence/server/isolation");
  const record = (testId: string, start: number, end: number, unplanned = false) => ({ testId, runId: unplanned ? "" : `r-${testId}`, ...(unplanned ? { unplanned: true } : {}), retry: 0, passed: true, har: null, repeatEachIndex: 0, status: "passed", workerStartMs: start, workerEndMs: end, parallelIndex: 0 });
  const windows = windowsOf([record("a", 100, 200), record("setup", 200, 300, true), record("b", 300, 400)]);
  assert.equal(windows.length, 3);
  const lines = [line(RESET, 101, 105), line(RESET, 201, 205), line("/c/poll", 250, 320), line(RESET, 301, 305), line("/c/y", 310, 350)];
  const out = flags(attemptIsolation(windows, log(lines), OPTS));
  assert.equal(out["setup#0"]!.includes("work_drained"), false);
  assert.deepEqual(out["a#0"], ALL);
});

// Fable B4: only a route that calls the registry's proven total reset resets; a globalThis write
// or an unreadable registry function writes `store:process:*` too, and drops nothing.
test("B4: resetIsTotal needs the route's totalReset fact, and confinedBy accepts only named process stores, through the live path", async () => {
  const { confinedBy, resetIsTotal } = await import("../src/evidence/server/isolation");
  const { routeStatesUnder } = await import("../src/evidence/enrich");
  const { BENCH, sourceTree } = await import("./support/store-tree");
  const states = routeStatesUnder(
    {
      routes: [
        { id: "route:/api/bench/test-reset", closure: ["file:app/api/bench/test-reset/route.ts"], outputs: [], consumers: [], navigates: [], flags: [] },
        { id: "route:/api/login", closure: ["file:app/api/login/route.ts"], outputs: [], consumers: [], navigates: [], flags: [] },
      ],
      admission: [],
      closureBudgetExceeded: false,
      unplaced: [],
    },
    sourceTree({ ...BENCH, "app/api/login/route.ts": `export function POST() { (globalThis as any).sessions = {}; return new Response(""); }\n` }),
    () => false,
  );
  // Process state outside the registry (Fable action-proof review): the reset can't drop it, so it isn't total.
  const { resetNotTotalWhy } = await import("../src/evidence/server/isolation");
  assert.equal(resetIsTotal(states, RESET), false);
  assert.match(resetNotTotalWhy(states, RESET) ?? "", /outside the registry/);
  assert.equal(resetIsTotal(states, "/api/login"), false, "a globalThis write is no reset");
  const bench = routeStatesUnder({ routes: [{ id: "route:/api/bench/test-reset", closure: ["file:app/api/bench/test-reset/route.ts"], outputs: [], consumers: [], navigates: [], flags: [] }], admission: [], closureBudgetExceeded: false, unplaced: [] }, sourceTree(BENCH), () => false);
  assert.equal(resetIsTotal(bench, RESET), true, "the bench alone");
  assert.equal(resetNotTotalWhy(bench, RESET), null);
  assert.equal(confinedBy(states)(line("/api/login", 100, 300)), false, "store:process:* is never confined");
  // Hand-built: a wildcard writer without the fact.
  assert.equal(resetIsTotal([{ route: "route:/api/bench/test-reset", stores: [{ id: "store:process:*", access: "writer" }], guards: [] }], RESET), false);
});

// Group B (A12 replay #6, challenges.spec.ts:16): the browser's late chunk loads run no app code.
test("a build static asset (/_next/static) loaded after the attempt ended doesn't cost teardown; anything else after the end still does, `/_next/image` included", () => {
  const { attempts, lines } = clean();
  const chunks = [line("/_next/static/chunks/a.js", 250, 252), line("/_next/static/css/b.css", 251, 253)];
  assert.deepEqual(flags(attemptIsolation(attempts, log([...lines, ...chunks]), OPTS))["a#0"], ALL);
  for (const p of ["/_next/image", "/_next/data/x/a.json", "/favicon.ico", "/c/x"]) {
    assert.equal(flags(attemptIsolation(attempts, log([...lines, line(p, 250, 252)]), OPTS))["a#0"]!.includes("teardown_verified"), false, p);
  }
  // Under a basePath, the same asset is `/base/_next/static/…`.
  assert.deepEqual(flags(attemptIsolation(attempts, log([...lines, line("/base/_next/static/chunks/a.js", 250, 252)]), { ...OPTS, basePath: "/base" }))["a#0"], ALL);
  assert.equal(flags(attemptIsolation(attempts, log([...lines, line("/base/_next/static/chunks/a.js", 250, 252)]), OPTS))["a#0"]!.includes("teardown_verified"), false, "no basePath given: not the build's");
});

test("attribution and isolation read one static predicate: what attribution calls the build's static is exactly what the teardown check leaves out", async () => {
  const { isBuildStatic } = await import("../src/evidence/server/static-path");
  assert.equal(isBuildStatic("/_next/static/chunks/a.js"), true);
  assert.equal(isBuildStatic("/base/_next/static/chunks/a.js", "/base"), true);
  for (const p of ["/_next/image", "/_next/static", "/_next/staticx/a.js", "/public/a.js", "/base/_next/static/a.js"]) assert.equal(isBuildStatic(p), false, p);
});

test("a window that ends at its last step recovers the attempt's own late requests (A12 replay #7–#10), and one whose step end would reach past the next attempt's begin keeps its slot end with teardown and drain unproven", async () => {
  const { windowsOf } = await import("../src/evidence/server/isolation");
  const rec = (testId: string, start: number, slotEnd: number, end: number) => ({ testId, retry: 0, repeatEachIndex: 0, status: "passed", workerStartMs: start, workerEndMs: end, workerSlotEndMs: slotEnd, parallelIndex: 0 });
  // a's own request at 205 lies past its slot end (200) but inside its step end (210).
  const lines = [line(RESET, 101, 105), line("/c/x", 205, 207), line(RESET, 301, 305)];
  assert.deepEqual(flags(attemptIsolation(windowsOf([rec("a", 100, 200, 210), rec("b", 300, 400, 400)]), log(lines), OPTS)), { "a#0": ALL, "b#0": ALL });
  // Step end past b's begin: the slot end stands, teardown isn't proven, and the windows still don't overlap.
  const clipped = flags(attemptIsolation(windowsOf([rec("a", 100, 200, 320), rec("b", 300, 400, 400)]), log(lines), OPTS));
  assert.deepEqual(clipped["a#0"], ["reset_first", "non_overlapping"]);
  assert.deepEqual(clipped["b#0"], ALL);
});

// Group A (A12 replay #1–#5): the client closed the connection; whether the app's work finished is the handler's end.
test("an aborted request whose handler ended its response before the next reset is drained; one with no handler end, or one ended after the reset, isn't", () => {
  const { attempts, lines } = clean();
  const aborted = (handlerEndMs?: number) => ({ ...line("/c/log", 150, 160, null), ...(handlerEndMs !== undefined ? { handlerEndMs } : {}) });
  assert.deepEqual(flags(attemptIsolation(attempts, log([...lines, aborted(280)]), OPTS))["a#0"], ALL);
  assert.equal(flags(attemptIsolation(attempts, log([...lines, aborted()]), OPTS))["a#0"]!.includes("work_drained"), false, "no handler end: not drained");
  assert.equal(flags(attemptIsolation(attempts, log([...lines, aborted(310)]), OPTS))["a#0"]!.includes("work_drained"), false, "ended after the next reset began");
});

test("a window clipped to its slot end clears work_drained too: a request in the clipped span, the attempt's own, may not have finished (Fable r2 N1)", async () => {
  const { windowsOf } = await import("../src/evidence/server/isolation");
  const rec = (testId: string, start: number, slotEnd: number, end: number) => ({ testId, retry: 0, repeatEachIndex: 0, status: "passed", workerStartMs: start, workerEndMs: end, workerSlotEndMs: slotEnd, parallelIndex: 0 });
  // A: slot end 120, step end 155; B begins 150. A's /a at 130 never answered.
  const lines = [line(RESET, 101, 105), line("/a", 130, null, null), line(RESET, 151, 155)];
  const out = flags(attemptIsolation(windowsOf([rec("a", 100, 120, 155), rec("b", 150, 200, 200)]), log(lines), OPTS));
  assert.deepEqual(out["a#0"], ["reset_first", "non_overlapping"]);
});

// S4b review (sol blocker 5): when the reset isn't total, the log says why.
test("resetNotTotalWhy names why the reset route isn't a total reset: its state's own reason, no state, or none at all when it is", async () => {
  const { resetNotTotalWhy } = await import("../src/evidence/server/isolation");
  const reset = "/api/bench/test-reset";
  const state = (over: object) => ({ route: `route:${reset}`, stores: [{ id: "store:process:*", access: "writer" as const }], guards: [], ...over });
  assert.equal(resetNotTotalWhy([state({ totalReset: true })], reset), null);
  assert.match(resetNotTotalWhy([state({ notTotal: 'route.ts:4 reset() (it clears "a." and leaves the "b." stores)' })], reset) ?? "", /leaves the "b\." stores/);
  assert.match(resetNotTotalWhy([state({})], reset) ?? "", /no proven/);
  assert.match(resetNotTotalWhy([], reset) ?? "", /no route state/);
  assert.match(resetNotTotalWhy(null, reset) ?? "", /no route state/);
});
