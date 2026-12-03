/**
 * A12 (PQA-3201, BUILD-PLAN §10 "recording composition gap"): a recording composes its v3
 * footprints from every part — bounds and producers (A4), the keyed inventory (A7), the
 * contract runs (A11), per-member isolation (A11) and per-member effects (A9). Any part
 * missing keeps version 2: never an empty part read as complete.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { composeV3Parts, type ComposeInput } from "../src/evidence/compose-v3";
import { footprintsRecording } from "../src/evidence/recording";
import { encodePayload } from "../src/evidence/codec";

const key = Buffer.alloc(32, 7);
const reset = { pid: 1, seq: 0, method: "POST", path: "/api/bench/test-reset", forwarded: null, status: 200, startMs: 100, endMs: 101 };
const line = (seq: number, p: string, at: number) => ({ pid: 1, seq, method: "GET", path: p, forwarded: null, status: 200, startMs: at, endMs: at + 1 });

function input(overrides: Partial<ComposeInput> = {}): ComposeInput {
  const records = [
    { testId: "t1", runId: "r1", retry: 0, passed: true, har: null, file: "/repo/e2e/a.spec.ts", line: 3, repeatEachIndex: 0, status: "passed", beginMs: 99, workerStartMs: 99, workerEndMs: 120, parallelIndex: 0, endMs: 120, identity: { path: "e2e/a.spec.ts", titlePath: ["a"], project: "chromium", repeat: 0 } },
    { testId: "t2", runId: "r2", retry: 0, passed: true, har: null, file: "/repo/e2e/contract.spec.ts", line: 5, repeatEachIndex: 0, status: "passed", beginMs: 130, workerStartMs: 130, workerEndMs: 150, parallelIndex: 0, endMs: 150, identity: { path: "e2e/contract.spec.ts", titlePath: ["reset"], project: "chromium", repeat: 0 } },
  ];
  const bounds = new Map([
    ["e2e/a.spec.ts:3", { bound: { state: "verified" as const, routes: ["/a"] }, producers: ["lib/x.ts"] }],
    ["e2e/contract.spec.ts:5", { bound: { state: "all_routes" as const, cause: "address" as const }, producers: [] }],
  ]);
  return {
    records,
    attributed: {
      result: { qualification: { cause: null, run: null, route: null }, invocations: [{ runs: ["r1", "r2"], excess: [], servedUnexplained: false }] },
      locate: (r) => bounds.get(`${r.file!.replace("/repo/", "")}:${r.line}`),
    },
    inventory: [records[0]!.identity, records[1]!.identity],
    contractFiles: ["e2e/contract.spec.ts"],
    jobRecords: records,
    invocations: [{ log: { state: "ok", lines: [reset, line(1, "/a", 105), { ...reset, seq: 2, startMs: 131, endMs: 132 }], probes: 0, inFlight: 0, overflow: false }, tests: ["t1", "t2"], buildChanged: false, problems: [] }],
    isolation: { resetPath: "/api/bench/test-reset", workers: 1 },
    states: [{ route: "route:/a", stores: [{ id: "store:process:cart", access: "writer" }], guards: [] }],
    routes: ["/a"],
    direct: new Map([["e2e/a.spec.ts", { writes: [], reads: [] }], ["e2e/contract.spec.ts", { writes: [], reads: [] }]]),
    ...overrides,
  };
}

const members = [
  { run: "r1", attempts: [{ retry: 0, passed: true }], evidence: [{ keys: ["file:a.ts"], paths: [], partial: [], reasons: [] }] },
  { run: "r2", attempts: [{ retry: 0, passed: true }], evidence: [{ keys: [], paths: [], partial: [], reasons: [] }] },
];
const compose = (parts: ReturnType<typeof composeV3Parts>) => footprintsRecording(key, { layers: ["browser", "server"], measured: ["code", "route"], members, codecVersion: 3, v3: parts } as never);

test("with every part, a recording composes v3: inventory, contract runs, per-member isolation, effects, bounds, producers", () => {
  const parts = composeV3Parts(input());
  assert.deepEqual(parts.contracts, ["r2"]);
  assert.equal(parts.inventory?.length, 2);
  assert.deepEqual([...parts.isolation.keys()].sort(), ["r1", "r2"]);
  assert.deepEqual(parts.effects.get("r1"), { writes: ["store:process:cart"], reads: ["store:process:cart"] });
  // An all-routes member's effects are its spec's direct ones (none here) plus the reset fixture's write (here the reset route
  // serves no state and no app route: nothing), never every store: Peeps unions the recorded routes itself (all_routes precision).
  assert.deepEqual(parts.effects.get("r2"), { writes: [], reads: [] }, "an all-routes test's own effects, not every store");
  const blob = compose(parts);
  assert.ok("inventory" in blob && "contracts" in blob, JSON.stringify(Object.keys(blob)));
  assert.equal(encodePayload(blob, 3, 3)[4], 3);
});

test("any part missing keeps version 2: no inventory, no contracts read, no request log, no route states", () => {
  for (const [name, overrides] of Object.entries<Partial<ComposeInput>>({
    inventory: { inventory: null },
    contracts: { contractFiles: null },
    "request log": { invocations: [{ log: null, tests: ["t1", "t2"], buildChanged: false, problems: [] }] },
    "isolation options": { isolation: null },
    "route states": { states: null },
  })) {
    const blob = compose(composeV3Parts(input(overrides)));
    assert.ok(!("inventory" in blob), `${name}: ${JSON.stringify(Object.keys(blob))}`);
  }
});

test("a member whose attempts have no window has no isolation evidence: version 2, never an empty list read as none", () => {
  const base = input();
  const records = base.records.map((r) => (r.runId === "r2" ? { ...r, beginMs: null, workerStartMs: null, workerEndMs: null } : r));
  const parts = composeV3Parts({ ...base, records, jobRecords: records });
  assert.equal(parts.isolation.has("r2"), false);
  assert.ok(!("inventory" in compose(parts)));
});

test("end to end: the upload a v3 recording sends is version 3 with all four parts, version 2 with any one missing", async () => {
  const { gunzipSync } = await import("node:zlib");
  const { evidencePath, uploadEvidence } = await import("../src/evidence/upload");
  const { decodePayload } = await import("../src/evidence/codec");
  const sent = async (overrides: Partial<ComposeInput>) => {
    const calls: Uint8Array[] = [];
    const transport = { postBytes: async (_p: string, bytes: Uint8Array) => (calls.push(bytes), { status: "published" }), postJson: async () => ({}) };
    await uploadEvidence(transport as never, { batchId: "b1", key, layers: ["browser", "server"], measured: ["code", "route"], members: members as never, codecVersion: 3, v3: composeV3Parts(input(overrides)), writer: 3 });
    void evidencePath;
    return gunzipSync(calls[0]!);
  };
  const full = await sent({});
  assert.equal(full[4], 3);
  const blob = decodePayload(full);
  assert.ok(blob.kind === "footprints" && blob.contracts?.length === 1 && blob.inventory?.length === 2 && blob.members.every((m) => m.isolation && m.effects), JSON.stringify(blob).slice(0, 300));
  for (const missing of [{ inventory: null }, { contractFiles: null }, { isolation: null }, { states: null }] as Array<Partial<ComposeInput>>) {
    const bytes = await sent(missing);
    const decoded = decodePayload(bytes);
    assert.ok(decoded.kind === "footprints" && decoded.inventory === undefined && decoded.members.every((m) => m.effects === undefined), JSON.stringify(Object.keys(missing)));
  }
});

test("a member whose only attempt Playwright skipped ran nothing: its isolation is the empty list, read from a log, not a part missing (A12 acceptance: lab.spec.ts:443)", () => {
  const base = input();
  const records = base.records.map((r) => (r.runId === "r2" ? { ...r, status: "skipped", beginMs: 130, workerStartMs: 130, workerEndMs: 130, endMs: 130 } : r));
  const parts = composeV3Parts({ ...base, records, jobRecords: records });
  assert.deepEqual(parts.isolation.get("r2"), []);
  assert.ok("inventory" in compose(parts));
  // With no log for its invocation, nothing is read: still missing.
  const noLog = composeV3Parts({ ...base, records, jobRecords: records, invocations: [{ log: null, tests: ["t1", "t2"], problems: [] }] });
  assert.equal(noLog.isolation.has("r2"), false);
});

test("the ambient invocation (no runs) isn't written: the codec refuses an invocation with no runs; what it served is in the verdict already (A12 acceptance)", () => {
  const base = input();
  const parts = composeV3Parts({ ...base, attributed: { ...base.attributed, result: { ...base.attributed.result, invocations: [{ runs: [], excess: [], servedUnexplained: false }, ...base.attributed.result.invocations] } } });
  assert.deepEqual(parts.invocations, base.attributed.result.invocations);
  assert.equal(encodePayload(compose(parts), 3, 3)[4], 3);
});

// ---- A12 review (sol 1–9, Opus 1–8): anything missing or unproven keeps v2 or the conservative answer.

const RESET = "/api/bench/test-reset";
const ALL = ["reset_first", "teardown_verified", "work_drained", "non_overlapping"];
/** The reset route's head state proves a total reset, and the fixture's teardown is proven: the bits can be read. */
const proven = (over: Partial<ComposeInput> = {}): ComposeInput => {
  const base = input();
  return {
    ...base,
    isolation: { resetPath: RESET, workers: 1, teardownProven: true },
    states: [...base.states!, { route: `route:${RESET}`, stores: [{ id: "store:process:*", access: "writer" }], guards: [], totalReset: true }],
    routes: ["/a", RESET],
    ...over,
  };
};
const okLog = (...lines: ReturnType<typeof line>[]) => ({ state: "ok" as const, lines, probes: 0, inFlight: 0, overflow: false });
type Rec = ComposeInput["records"][number];
const rec = (testId: string, runId: string, begin: number, end: number, over: Partial<Rec> = {}): Rec => ({
  testId, runId, retry: 0, passed: true, har: null, file: `/repo/e2e/${testId}.spec.ts`, line: 1, repeatEachIndex: 0, status: "passed", beginMs: begin, workerStartMs: begin, workerEndMs: end, parallelIndex: 0, endMs: end,
  identity: { path: `e2e/${testId}.spec.ts`, titlePath: [testId], project: "chromium", repeat: 0 }, ...over,
});

test("each attempt's flags, read from its own invocation's log: two invocations, a proven reset, logs never swapped (Opus L6.1, sol 9)", () => {
  const records = [rec("t1", "r1", 100, 120), rec("t2", "r2", 200, 220)];
  const first = okLog({ ...reset, startMs: 101, endMs: 102 }, line(1, "/a", 105));
  const second = okLog({ ...reset, startMs: 201, endMs: 202 });
  const base = proven({ records, jobRecords: records, inventory: records.map((r) => r.identity!), invocations: [{ log: first, tests: ["t1"], problems: [] }, { log: second, tests: ["t2"], problems: [] }] });
  const parts = composeV3Parts(base);
  assert.deepEqual(Object.fromEntries(parts.isolation), { r1: [{ retry: 0, repeatEachIndex: 0, flags: ALL }], r2: [{ retry: 0, repeatEachIndex: 0, flags: ALL }] });
  // Swapped, neither attempt's window holds its reset: no reset_first for either.
  const swapped = composeV3Parts({ ...base, invocations: [{ log: second, tests: ["t1"], problems: [] }, { log: first, tests: ["t2"], problems: [] }] });
  for (const run of ["r1", "r2"]) assert.ok(!swapped.isolation.get(run)![0]!.flags.includes("reset_first"), run);
});

test("the inventory is the whole list's exact identities, projects and repeats kept (Opus L6.6)", () => {
  const identities = [
    { path: "e2e/a.spec.ts", titlePath: ["a"], project: "chromium", repeat: 0 },
    { path: "e2e/a.spec.ts", titlePath: ["a"], project: "firefox", repeat: 0 },
    { path: "e2e/a.spec.ts", titlePath: ["a"], project: "chromium", repeat: 1 },
  ];
  assert.deepEqual(composeV3Parts(input({ inventory: identities })).inventory, identities);
});

test("two Peeps projects in one job: each project's footprints name only its own runs, a foreign qualification run is null with its cause kept, and both encode as v3 (A12 review: Opus 1, sol 5)", () => {
  const mine = [rec("t1", "r1", 100, 120)];
  const theirs = [rec("t3", "r3", 130, 150)];
  const jobRecords = [...mine, ...theirs];
  const log = okLog({ ...reset, startMs: 101, endMs: 102 }, { ...reset, seq: 1, startMs: 131, endMs: 132 });
  const parts = composeV3Parts(proven({
    records: mine,
    jobRecords,
    inventory: jobRecords.map((r) => r.identity!),
    contractFiles: [],
    invocations: [{ log, tests: ["t1", "t3"], problems: [] }],
    attributed: { result: { qualification: { cause: "route_unexplained", run: "r3", route: null }, invocations: [{ runs: ["r1", "r3"], excess: ["/x"], servedUnexplained: true }, { runs: ["r3"], excess: [], servedUnexplained: false }] }, locate: () => ({ bound: { state: "verified", routes: ["/a"] }, producers: [] }) },
  }));
  assert.deepEqual(parts.invocations, [{ runs: ["r1"], excess: ["/x"], servedUnexplained: true }]);
  assert.deepEqual(parts.qualification, { cause: "route_unexplained", run: null, file: null });
  assert.deepEqual([...parts.isolation.keys()], ["r1"]);
  const blob = footprintsRecording(key, { layers: ["browser", "server"], measured: ["code", "route"], members: [members[0]!], codecVersion: 3, v3: parts } as never);
  assert.equal(encodePayload(blob, 3, 3)[4], 3);
});

test("another project's attempt in the same invocation bounds this project's isolation: its window is read, and one without a window leaves this invocation's bits unproven (A12 review: sol 2, Opus 7)", () => {
  const mine = [rec("t1", "r1", 100, 120)];
  // Their attempt ran between mine and the next reset, and a request of mine finished after it began.
  const theirs = rec("t3", "r3", 125, 150);
  const log = okLog({ ...reset, startMs: 101, endMs: 102 }, line(1, "/a", 110), { ...line(2, "/elsewhere", 115), endMs: 140 }, { ...reset, seq: 3, startMs: 126, endMs: 127 });
  const base = proven({ records: mine, jobRecords: [...mine, theirs], contractFiles: [], invocations: [{ log, tests: ["t1", "t3"], problems: [] }] });
  assert.ok(!composeV3Parts(base).isolation.get("r1")![0]!.flags.includes("work_drained"), "their reset came before my request finished");
  // Their attempt with no window: the invocation can't be read.
  const unwindowed = { ...theirs, workerStartMs: null, workerEndMs: null };
  assert.equal(composeV3Parts({ ...base, jobRecords: [...mine, unwindowed] }).isolation.has("r1"), false);
  // An unplanned attempt (run "") counts the same.
  const unplanned = { ...theirs, runId: "", unplanned: true, identity: undefined };
  assert.ok(!composeV3Parts({ ...base, jobRecords: [...mine, unplanned] }).isolation.get("r1")![0]!.flags.includes("work_drained"));
  // A test the invocation counted with no record at all (its record failed to write): unproven.
  assert.equal(composeV3Parts({ ...base, jobRecords: mine }).isolation.has("r1"), false);
});

test("a member's isolation is complete only when every attempt has an entry: a retry with no window keeps v2 (A12 review: sol 1, Opus 4b)", () => {
  const records = [rec("t1", "r1", 100, 120, { passed: false, status: "failed" }), rec("t1", "r1", 130, 150, { retry: 1, workerStartMs: null, workerEndMs: null })];
  const parts = composeV3Parts(proven({ records, jobRecords: records, inventory: [records[0]!.identity!], contractFiles: [], invocations: [{ log: okLog({ ...reset, startMs: 101, endMs: 102 }), tests: ["t1"], problems: [] }] }));
  assert.equal(parts.isolation.has("r1"), false);
  const blob = footprintsRecording(key, { layers: ["browser", "server"], measured: ["code", "route"], members: [{ run: "r1", attempts: [{ retry: 0, passed: false }, { retry: 1, passed: true }], evidence: [{ keys: [], paths: [], partial: [], reasons: [] }] }], codecVersion: 3, v3: parts } as never);
  assert.ok(!("inventory" in blob));
});

test("only a skip before the attempt started (duration 0) ran nothing: a skip part way through needs its own entry, and with no window keeps v2 (A12 review: Opus 4a, sol 1)", () => {
  const base = input();
  const midBody = base.records.map((r) => (r.runId === "r2" ? { ...r, status: "skipped", workerStartMs: 130, workerEndMs: 140 } : r));
  const parts = composeV3Parts({ ...base, records: midBody, jobRecords: midBody });
  assert.equal(parts.isolation.get("r2")?.length, 1, "it ran: an entry, not the empty list");
  const unwindowed = base.records.map((r) => (r.runId === "r2" ? { ...r, status: "skipped", workerStartMs: 130, workerEndMs: null } : r));
  assert.equal(composeV3Parts({ ...base, records: unwindowed, jobRecords: unwindowed }).isolation.has("r2"), false);
});

test("a lifecycle problem, problems not read, or a request log that isn't whole (request_log_lost, transport_uncounted) proves no isolation: v2, never bits (A12 review: Opus 3, sol 8)", () => {
  const base = input();
  const log = base.invocations[0]!.log!;
  for (const [name, invocation] of Object.entries({
    "ready_before_start": { log, tests: ["t1", "t2"], problems: ["ready_before_start"] },
    "problems unread": { log, tests: ["t1", "t2"] },
    "request_log_lost": { log: { ...log, state: "request_log_lost" as const }, tests: ["t1", "t2"], problems: [] },
    "transport_uncounted": { log: { ...log, state: "transport_uncounted" as const }, tests: ["t1", "t2"], problems: [] },
  })) {
    const parts = composeV3Parts({ ...base, invocations: [invocation] });
    assert.equal(parts.isolation.size, 0, name);
    assert.ok(!("inventory" in compose(parts)), name);
  }
});

test("a test that ran in two invocations (a dependency project) can't be told apart in either: those invocations prove no isolation (A12 review: sol 6)", () => {
  const base = input();
  const log = base.invocations[0]!.log!;
  const parts = composeV3Parts({ ...base, invocations: [{ log, tests: ["t1", "t2"], problems: [] }, { log, tests: ["t1"], problems: [] }] });
  assert.equal(parts.isolation.has("r1"), false);
  assert.equal(parts.isolation.has("r2"), false);
});

test("a bound route with no route state is every store, never dropped; the `%5F` and `_` spellings are one route; a path no route serves runs no route's code (A12 review: Opus 2, sol 3)", () => {
  const bounds = (routes: string[]) => ({ ...input().attributed, locate: () => ({ bound: { state: "verified" as const, routes }, producers: [] }) });
  const states = [{ route: "route:/a", stores: [{ id: "store:process:cart", access: "writer" as const }], guards: [] }, { route: "route:/_bench", stores: [{ id: "store:fs", access: "reader" as const }], guards: [] }];
  const effects = (routes: string[], appRoutes: string[] | null) => composeV3Parts(input({ attributed: bounds(routes), states, routes: appRoutes })).effects.get("r1");
  // An app route the states don't name: every store.
  assert.deepEqual(effects(["/a", "/b"], ["/a", "/b", "/%5Fbench"]), { writes: ["store:*", "store:process:cart"], reads: ["store:*", "store:process:cart"] });
  // The test bounds' `/%5Fbench` is the states' `/_bench`.
  assert.deepEqual(effects(["/%5Fbench"], ["/a", "/%5Fbench"]), { writes: [], reads: ["store:fs"] });
  // A raw path a state's route serves: that route's stores.
  assert.deepEqual(effects(["/a/"], ["/a"])!.reads, ["store:process:cart"]);
  // No app route and no state serves it (a 404, a public file): nothing.
  assert.deepEqual(effects(["/a", "/favicon.ico"], ["/a"]), { writes: ["store:process:cart"], reads: ["store:process:cart"] });
  // A wildcard bound entry meets the routes it could be (Fable N0): `*+` and `**` reach /api/items/:id's stores.
  const apiStates = [{ route: "route:/api/items/:id", stores: [{ id: "store:db", access: "writer" as const }], guards: [] }];
  const apiEffects = (routes: string[]) => composeV3Parts(input({ attributed: bounds(routes), states: apiStates, routes: ["/api/items/:id"] })).effects.get("r1");
  for (const entry of ["/api/*+", "/api/**", "/api/*", "/api/items/:id"]) assert.deepEqual(apiEffects([entry]), { writes: ["store:db"], reads: ["store:db"] }, entry);
  assert.deepEqual(apiEffects(["/other/*+"]), { writes: [], reads: [] }, "a wildcard no route can be: nothing");
  // The app's routes unknown: a path no state serves can't be proven to serve none.
  assert.deepEqual(effects(["/a", "/favicon.ico"], null), { writes: ["store:*", "store:process:cart"], reads: ["store:*", "store:process:cart"] });
});

test("a contract test is told from its own record: one missing from the inventory, or with no identity, keeps v2, never silently not a contract (A12 review: Opus 5, sol 8)", () => {
  const base = input();
  // Not in the inventory.
  assert.equal(composeV3Parts({ ...base, inventory: [base.records[0]!.identity!] }).contracts, undefined);
  // No identity, in a contract file.
  const noIdentity = base.records.map((r) => (r.runId === "r2" ? { ...r, identity: undefined } : r));
  assert.equal(composeV3Parts({ ...base, records: noIdentity, jobRecords: noIdentity }).contracts, undefined);
  // A non-contract test with no identity changes nothing.
  const otherNoIdentity = base.records.map((r) => (r.runId === "r1" ? { ...r, identity: undefined } : r));
  assert.deepEqual(composeV3Parts({ ...base, records: otherNoIdentity, jobRecords: otherNoIdentity }).contracts, ["r2"]);
});

test("an upload whose v3 parts the encoder refuses sends version 2, never nothing (A12 review: sol 5)", async () => {
  const { gunzipSync } = await import("node:zlib");
  const { uploadEvidence } = await import("../src/evidence/upload");
  const calls: Uint8Array[] = [];
  const transport = { postBytes: async (_p: string, bytes: Uint8Array) => (calls.push(bytes), { status: "published" }), postJson: async () => ({}) };
  const parts = composeV3Parts(input());
  const foreign = { ...parts, invocations: [{ runs: ["someone-else"], excess: [], servedUnexplained: false }] };
  const logged: string[] = [];
  const ok = await uploadEvidence(transport as never, { batchId: "b1", key, layers: ["browser", "server"], measured: ["code", "route"], members: members as never, codecVersion: 3, v3: foreign, writer: 3 }, (m) => logged.push(m));
  assert.equal(ok, true);
  assert.equal(gunzipSync(calls[0]!)[4], 2);
  assert.ok(logged.some((m) => m.includes("version 2")), logged.join("\n"));
});

test("what a test's spec, fixtures and hooks touch directly joins its effects; a spec whose direct effects weren't read is every store, and none read at all keeps v2 (A12 review: sol 3, Opus 6)", () => {
  const direct = new Map([["e2e/a.spec.ts", { writes: ["store:fs"], reads: ["store:fs"] }]]);
  const parts = composeV3Parts(input({ direct }));
  assert.deepEqual(parts.effects.get("r1"), { writes: ["store:fs", "store:process:cart"], reads: ["store:fs", "store:process:cart"] });
  // r2's bound is every route: its spec's direct effects alone (none read for it: every store), the routes are Peeps' union.
  assert.deepEqual(parts.effects.get("r2"), { writes: ["store:*"], reads: ["store:*"] });
  assert.deepEqual(composeV3Parts(input({ direct: new Map([...direct, ["e2e/contract.spec.ts", { writes: ["store:fs"], reads: [] }]]) })).effects.get("r2"), { writes: ["store:fs"], reads: ["store:fs"] });
  // r1's spec not among those read: every store.
  assert.deepEqual(composeV3Parts(input({ direct: new Map() })).effects.get("r1"), { writes: ["store:*", "store:process:cart"], reads: ["store:*", "store:process:cart"] });
  // Not read at all: no effects for a verified test, so version 2.
  const none = composeV3Parts(input({ direct: null }));
  assert.equal(none.effects.has("r1"), false);
  assert.ok(!("inventory" in compose(none)));
});

// Fable N1: what happens today with `repeatEach > 1` is that the job records nothing, at any version: two
// records of one run share a retry, and the codec's retry-only attempts refuse that on the v2 encode too.
// The composer still leaves such a run out of isolation, so it can never be written as v3; the upload
// below pins today's behaviour (nothing sent), which this PR doesn't change.
test("a run Playwright repeated (repeatEach > 1) records nothing, as today: the composer gives it no isolation, and the upload, v2 included, sends nothing (A12 review: sol 6, Fable N1)", async () => {
  const base = input();
  const repeated = [...base.records, { ...base.records[0]!, testId: "t1-repeat1", repeatEachIndex: 1, workerStartMs: 160, workerEndMs: 170, beginMs: 160, endMs: 170, identity: { ...base.records[0]!.identity!, repeat: 1 } }];
  const log = { ...base.invocations[0]!.log!, lines: [...base.invocations[0]!.log!.lines, { ...reset, seq: 9, startMs: 161, endMs: 162 }] };
  const parts = composeV3Parts({ ...base, records: repeated, jobRecords: repeated, invocations: [{ log, tests: ["t1", "t2", "t1-repeat1"], problems: [] }] });
  assert.equal(parts.isolation.has("r1"), false);
  assert.ok(parts.isolation.has("r2"));
  const { uploadEvidence } = await import("../src/evidence/upload");
  const { membersOf } = await import("../src/evidence/members");
  const job = membersOf(repeated, [], { scripts: new Map(), sheets: new Map(), files: new Map() } as never, { coverage: false, har: true }, []);
  const sent: Uint8Array[] = [];
  const ok = await uploadEvidence({ postBytes: async (_p: string, b: Uint8Array) => (sent.push(b), {}), postJson: async () => ({}) } as never, { batchId: "b", key, layers: job.layers, measured: job.measured, members: job.members, codecVersion: 3, v3: parts, writer: 3 }, () => undefined);
  assert.deepEqual([ok, sent.length], [false, 0], "today's behaviour: nothing recorded");
});

// Fable B1: a setup project's test runs in every recording invocation. Each physical attempt now leaves
// its own record (one per Playwright process), so recordServer counts it in both invocations, and the
// composer can't place it in either: v2, never a hidden attempt.
test("a setup test that ran in two recording invocations, fed through recordServer's own counts: both invocations prove no isolation, and the upload keeps v2 (Fable B1)", async () => {
  const { recordServer } = await import("../src/evidence/server/record");
  const records: Array<ComposeInput["records"][number] & { invocation?: number }> = [];
  const reset = (at: number) => ({ pid: 1, seq: at, method: "POST", path: "/api/bench/test-reset", forwarded: null, status: 200, startMs: at, endMs: at + 1 });
  const logs = [okLog(reset(101), reset(201)), okLog(reset(301), reset(401))];
  let call = 0;
  const result = await recordServer({
    perRun: 1,
    app: { start: "x", readyUrl: "http://127.0.0.1:1", reset: null, cwd: "/", env: {} },
    specs: ["/repo/e2e/a.spec.ts", "/repo/e2e/b.spec.ts"],
    preload: "/p",
    coverageDir: "/c",
    scripts: new Map(),
    nextDir: "/repo/.next",
    runTests: async (files, index) => {
      if (!files) return 0;
      // The setup test X runs first in each invocation, then that invocation's own test.
      const base = index === 1 ? 100 : 300;
      records.push(rec("x", "", base - 10, base - 5, { unplanned: true, identity: undefined, invocation: index } as never));
      records.push(rec(index === 1 ? "t1" : "t2", index === 1 ? "r1" : "r2", base, base + 20, { invocation: index } as never));
      return 0;
    },
    attempts: () => records.map((r) => ({ testId: r.testId, file: r.file ?? null, ...(r.unplanned ? { unplanned: true } : {}) })),
    invoke: async (_a, o, tests) => ({ exitCode: await tests(), coverage: { started: [1], taken: [1], covered: [1], unreadable: 0, problems: [], files: [], requests: o.kind === "spec" ? logs[call++]! : okLog() } }),
  });
  const invocations = result.server.invocations!;
  assert.deepEqual(invocations.slice(1).map((i) => i.tests), [["x", "t1"], ["x", "t2"]], "X is counted in both invocations");
  const own = records.filter((r) => r.runId !== "");
  const parts = composeV3Parts(proven({ records: own, jobRecords: records, inventory: own.map((r) => r.identity!), contractFiles: [], invocations }));
  assert.equal(parts.isolation.size, 0);
  const blob = footprintsRecording(key, { layers: ["browser", "server"], measured: ["code", "route"], members: own.map((r) => ({ run: r.runId, attempts: [{ retry: 0, passed: true }], evidence: [{ keys: [], paths: [], partial: [], reasons: [] }] })), codecVersion: 3, v3: parts } as never);
  assert.ok(!("inventory" in blob));
});

// Fable q-allroutes point 3 (rule D): the auto fixture's blind total reset writes every process
// store without reading it, outside the contract files, whose own code calls the reset.
test("a blind total reset's store:process:* is a write, not a read, outside the contract files; unproven, or a contract, it stays a read", () => {
  const states = [
    { route: "route:/a", stores: [{ id: "store:process:cart", access: "writer" as const }], guards: [] },
    { route: "route:/api/bench/test-reset", stores: [{ id: "store:process:*", access: "writer" as const }], guards: [], totalReset: true },
  ];
  const bounds = new Map([
    ["e2e/a.spec.ts:3", { bound: { state: "verified" as const, routes: ["/a", "/api/bench/test-reset"] }, producers: [] }],
    ["e2e/contract.spec.ts:5", { bound: { state: "verified" as const, routes: ["/api/bench/test-reset"] }, producers: [] }],
  ]);
  const at = (resetBlind: boolean | undefined, total = true) => {
    const base = input({ states: total ? states : [states[0]!, { ...states[1]!, totalReset: false }], routes: ["/a", "/api/bench/test-reset"] });
    return composeV3Parts({ ...base, attributed: { ...base.attributed, locate: (r) => bounds.get(`${r.file!.replace("/repo/", "")}:${r.line}`) }, isolation: { ...base.isolation!, ...(resetBlind === undefined ? {} : { resetBlind }) } }).effects;
  };
  assert.deepEqual(at(true).get("r1"), { writes: ["store:process:*", "store:process:cart"], reads: ["store:process:cart"] });
  assert.deepEqual(at(true).get("r2"), { writes: ["store:process:*"], reads: ["store:process:*"] }, "a contract file's own code calls the reset");
  for (const [blind, total, why] of [[false, true, "unproven"], [undefined, true, "unread"], [true, false, "not total"]] as const) {
    assert.deepEqual(at(blind, total).get("r1"), { writes: ["store:process:*", "store:process:cart"], reads: ["store:process:*", "store:process:cart"] }, why);
  }
});

// All_routes precision (BUILD-PLAN §10 2026-12-02 12:25, F3): Peeps keeps an all-routes member's own effects and, on a closed
// world where every attempt landed on a recorded route, unions the recorded routes itself. `store:*` here would defeat that
// union, so the member composes what a verified member's direct effects compose: its spec's direct effects and the reset
// fixture's write, under the same blind-reset rule. Only a spec whose direct effects couldn't be read stays every store.
test("an all-routes member composes its spec's direct effects and the reset fixture's write, never every store; a spec it couldn't read stays every store", () => {
  const states = [
    { route: "route:/a", stores: [{ id: "store:process:cart", access: "writer" as const }], guards: [] },
    { route: "route:/api/bench/test-reset", stores: [{ id: "store:process:*", access: "writer" as const }], guards: [], totalReset: true },
  ];
  const bounds = new Map([
    ["e2e/a.spec.ts:3", { bound: { state: "all_routes" as const, cause: "address" as const }, producers: [] }],
    ["e2e/contract.spec.ts:5", { bound: { state: "all_routes" as const, cause: "address" as const }, producers: [] }],
  ]);
  // `resetBlind` null: the fixture's answer unread (no `resetBlind` at all).
  const at = (overrides: Partial<ComposeInput> = {}, resetBlind: boolean | null = true) => {
    const base = input({ states, routes: ["/a", "/api/bench/test-reset"], ...overrides });
    return composeV3Parts({ ...base, attributed: { ...base.attributed, locate: (r) => bounds.get(`${r.file!.replace("/repo/", "")}:${r.line}`) }, isolation: { ...base.isolation!, ...(resetBlind === null ? {} : { resetBlind }) } }).effects;
  };
  // No direct effects: empty, plus the blind reset's write; a contract file's own code calls the reset, so it reads it too.
  assert.deepEqual(at().get("r1"), { writes: ["store:process:*"], reads: [] });
  assert.deepEqual(at().get("r2"), { writes: ["store:process:*"], reads: ["store:process:*"] }, "a contract file's own code calls the reset");
  // The reset unproven blind: its write is a read as ever (the same rule as a verified member's).
  assert.deepEqual(at({}, false).get("r1"), { writes: ["store:process:*"], reads: ["store:process:*"] });
  assert.deepEqual(at({}, null).get("r1"), { writes: ["store:process:*"], reads: ["store:process:*"] });
  // Its spec's direct effects join: an external store written, a named key read, as a verified member's do.
  const direct = new Map([["e2e/a.spec.ts", { writes: ["store:external:mail"], reads: ["store:process:cart"] }], ["e2e/contract.spec.ts", { writes: [], reads: [] }]]);
  assert.deepEqual(at({ direct }).get("r1"), { writes: ["store:external:mail", "store:process:*"], reads: ["store:external:mail", "store:process:cart"] });
  // No reset known: its direct effects alone, as a verified member whose bound holds no reset.
  const base = input();
  assert.deepEqual(at({ direct, isolation: { ...base.isolation!, resetPath: null } }).get("r1"), { writes: ["store:external:mail"], reads: ["store:external:mail", "store:process:cart"] });
  // A reset the app's routes serve but no state names is an unknown route: every store, never dropped.
  assert.deepEqual(at({ states: [states[0]!] }).get("r1"), { writes: ["store:*"], reads: ["store:*"] });
  // Unreadable: a spec not among those read, one the scanner gave every store, or none read at all stays every store.
  for (const [why, effects] of [
    ["not among those read", at({ direct: new Map([["e2e/contract.spec.ts", { writes: [], reads: [] }]]) }).get("r1")],
    ["every store from the scanner", at({ direct: new Map([...direct, ["e2e/a.spec.ts", { writes: ["store:*"], reads: ["store:*"] }]]) }).get("r1")],
  ] as const) {
    assert.ok(effects!.writes.includes("store:*") && effects!.reads.includes("store:*"), `${why}: ${JSON.stringify(effects)}`);
  }
  assert.deepEqual(at({ direct: null }).get("r1"), { writes: ["store:*"], reads: ["store:*"] }, "none read at all");
  // An unqualified member is every store: Peeps refuses its recording before it reads any effects.
  bounds.set("e2e/a.spec.ts:3", { bound: { state: "unqualified", cause: "app_lost" } as never, producers: [] });
  assert.deepEqual(at({ direct }).get("r1"), { writes: ["store:*"], reads: ["store:*"] }, "unqualified");
});

// I6 item 3: a v3 member keeps the legacy tokens the v2 path writes, so today's rules still read it.
test("a v3 member carries the same legacy tokens as the v2 recording of the same evidence", () => {
  const v3 = compose(composeV3Parts(input()));
  const v2 = footprintsRecording(key, { layers: ["browser", "server"], measured: ["code", "route"], members, codecVersion: 3 } as never);
  assert.ok("inventory" in v3 && !("inventory" in v2));
  if (v3.kind !== "footprints" || v2.kind !== "footprints") return;
  assert.ok(v3.members.find((m) => m.run === "r1")!.tokens.length > 0);
  assert.deepEqual(v3.members.map((m) => [m.run, m.tokens]), v2.members.map((m) => [m.run, m.tokens]));
});

// All_routes precision (i): each member says whether attribution found every request on a recorded route.
test("each member carries attribution's landed verdict into the footprints; a member attribution never saw didn't land", () => {
  const base = input();
  const parts = composeV3Parts({ ...base, attributed: { ...base.attributed, result: { ...base.attributed.result, landed: { r1: true } } } });
  assert.deepEqual([...parts.landed], [["r1", true], ["r2", false]]);
  const blob = compose(parts);
  assert.ok(blob.kind === "footprints" && "inventory" in blob);
  if (blob.kind !== "footprints") return;
  assert.deepEqual(blob.members.map((m) => [m.run, m.landedOnRecorded]), [["r1", true], ["r2", false]]);
  assert.equal(encodePayload(blob, 3, 3)[4], 3);
  // A verdict read before landed existed: nothing landed.
  const { landed: _, ...older } = { ...base.attributed.result, landed: {} };
  assert.deepEqual([...composeV3Parts({ ...base, attributed: { ...base.attributed, result: older as never } }).landed], [["r1", false], ["r2", false]]);
});
