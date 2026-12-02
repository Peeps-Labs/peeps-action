/**
 * The recording's v3 wiring (PQA-3201 A12 review: Opus L6.7, sol 9): `recordEvidence` reads the
 * job's attempt records, attributes them, and composes each project's footprints from the
 * context `runTests` read before the tests (the whole inventory, the route states, the workers,
 * the contracts and the specs' direct effects). Two Peeps projects share one invocation.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import { recordEvidence, type RecordingV3Context } from "../src/report";
import { readRunnerEnv } from "../src/env";
import { decodePayload } from "../src/evidence/codec";
import { tokenOf } from "../src/evidence/hash";
import type { PeepsClient } from "../src/peeps";

const RESET = "/api/bench/test-reset";
const ALL = ["reset_first", "teardown_verified", "work_drained", "non_overlapping"];
const key = Buffer.alloc(32, 7);

async function recorded(t: { after(fn: () => unknown): void }, over: Partial<RecordingV3Context> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "peeps-record-evidence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = readRunnerEnv({ GITHUB_WORKSPACE: root, GITHUB_SHA: "0".repeat(40), RUNNER_TEMP: root, INPUT_PEEPS_URL: "https://peeps.test" });
  const at = (file: string) => path.join(root, file);
  const identity = (file: string, title: string, project = "chromium") => ({ path: file, titlePath: [title], project, repeat: 0 });
  const window = (begin: number, end: number) => ({ status: "passed", repeatEachIndex: 0, workerStartMs: begin, workerEndMs: end, parallelIndex: 0 });
  const records = [
    { testId: "t1", runId: "r1", retry: 0, passed: true, har: null, file: at("e2e/a.spec.ts"), line: 3, ...window(100, 120), identity: identity("e2e/a.spec.ts", "a") },
    { testId: "t2", runId: "r2", retry: 0, passed: true, har: null, file: at("e2e/contract.spec.ts"), line: 5, ...window(130, 150), identity: identity("e2e/contract.spec.ts", "reset") },
    // Another project's run in the same invocation, and an attempt Peeps never planned.
    { testId: "t3", runId: "r3", retry: 0, passed: true, har: null, file: at("e2e/a.spec.ts"), line: 3, ...window(160, 180), identity: identity("e2e/a.spec.ts", "a", "firefox") },
    { testId: "t4", runId: "", unplanned: true, retry: 0, passed: true, har: null, file: at("e2e/b.spec.ts"), line: 1, ...window(190, 200) },
  ];
  const reset = (seq: number, at: number) => ({ pid: 1, seq, method: "POST", path: RESET, forwarded: null, status: 200, startMs: at, endMs: at + 1 });
  const log = { state: "ok" as const, lines: [reset(0, 101), { pid: 1, seq: 1, method: "GET", path: "/a", forwarded: null, status: 200, startMs: 105, endMs: 106 }, reset(2, 131), reset(3, 161), reset(4, 191)], probes: 0, inFlight: 0, overflow: false };
  const footprint = { keys: [], loaded: [], partial: [], reasons: [] };
  const server = { ambient: footprint, byTest: new Map(), invocations: [{ log, tests: ["t1", "t2", "t3", "t4"], buildChanged: false, problems: [] }] };
  const bound = { bound: { state: "verified" as const, routes: ["/a", RESET] }, producers: ["lib/x.ts"] };
  const bounds = { byLocation: new Map([["e2e/a.spec.ts:3", bound], ["e2e/contract.spec.ts:5", bound]]), routes: ["/a", RESET], publicFiles: [] };
  const states = [
    { route: "route:/a", stores: [{ id: "store:process:cart", access: "writer" as const }], guards: [] },
    { route: `route:${RESET}`, stores: [{ id: "store:process:*", access: "writer" as const }], guards: [], totalReset: true },
  ];
  const v3: RecordingV3Context = {
    inventory: [identity("e2e/a.spec.ts", "a"), identity("e2e/contract.spec.ts", "reset"), identity("e2e/a.spec.ts", "a", "firefox"), identity("e2e/b.spec.ts", "b")],
    states,
    workers: 1,
    contracts: { resetPath: RESET, teardownProven: true, resetBlind: true, contracts: ["e2e/contract.spec.ts"], direct: { "e2e/a.spec.ts": { writes: ["store:fs"], reads: ["store:fs"] }, "e2e/contract.spec.ts": { writes: [], reads: [] }, "e2e/b.spec.ts": { writes: [], reads: [] } } },
    ...over,
  };
  const collect = { key, codecVersion: 3, coverage: false, tables: false };
  const projects = [
    { batchId: "b1", runIds: ["r1", "r2"], collect },
    { batchId: "b2", runIds: ["r3"], collect },
  ];
  const sent = new Map<string, Buffer>();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: { body: Uint8Array }) => {
    const batch = /batches\/([^/]+)\/evidence/.exec(url)?.[1];
    if (batch) sent.set(batch, gunzipSync(Buffer.from(init.body)));
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const peeps = { token: async () => "t" } as unknown as PeepsClient;
    const fingerprint = { scripts: new Map(), sheets: new Map(), files: new Map() };
    await recordEvidence(env, peeps, { fingerprint, projects, bounds: Promise.resolve(bounds), v3 } as never, { read: (prefix: string) => (prefix === "att-" ? records : []) }, { coverage: false, har: true }, server as never, 3);
  } finally {
    globalThis.fetch = realFetch;
  }
  return sent;
}

test("each project's upload is version 3: its own runs, the contract run, each attempt's flags, its direct effects; the other project's runs and the unplanned attempt are in no list", async (t) => {
  const sent = await recorded(t);
  assert.deepEqual([...sent.keys()].sort(), ["b1", "b2"]);
  const mine = decodePayload(sent.get("b1")!);
  assert.equal(sent.get("b1")![4], 3);
  assert.ok(mine.kind === "footprints" && mine.inventory && mine.contracts && mine.invocations && mine.qualification);
  assert.deepEqual(mine.contracts, ["r2"]);
  assert.equal(mine.inventory.length, 4, "the whole inventory, every project's");
  assert.deepEqual(mine.invocations.map((i) => i.runs), [["r1", "r2"]]);
  assert.deepEqual(mine.members.map((m) => [m.run, m.isolation]), [["r1", [{ retry: 0, repeatEachIndex: 0, flags: ALL }]], ["r2", [{ retry: 0, repeatEachIndex: 0, flags: ALL }]]]);
  // r1's spec writes a file directly: its effects hold one more store than r2's.
  const r1 = mine.members.find((m) => m.run === "r1")!;
  const r2 = mine.members.find((m) => m.run === "r2")!;
  assert.equal(r1.effects!.writes.length, r2.effects!.writes.length + 1);
  // The blind reset (rule D) reaches the composer: outside the contract file its every-process-store write reads nothing.
  const everyProcess = tokenOf(key, "store:process:*");
  assert.ok(r1.effects!.writes.includes(everyProcess) && !r1.effects!.reads.includes(everyProcess), JSON.stringify(r1.effects));
  assert.ok(r2.effects!.reads.includes(everyProcess), "the contract file's own code calls the reset");
  const unproven = decodePayload((await recorded(t, { contracts: { resetPath: RESET, teardownProven: true, resetBlind: false, contracts: ["e2e/contract.spec.ts"], direct: { "e2e/a.spec.ts": { writes: [], reads: [] }, "e2e/contract.spec.ts": { writes: [], reads: [] }, "e2e/b.spec.ts": { writes: [], reads: [] } } } })).get("b1")!);
  assert.ok(unproven.kind === "footprints" && unproven.members.find((m) => m.run === "r1")!.effects!.reads.includes(everyProcess), "unproven: a read");
  const theirs = decodePayload(sent.get("b2")!);
  assert.ok(theirs.kind === "footprints" && theirs.invocations);
  assert.equal(sent.get("b2")![4], 3);
  assert.deepEqual(theirs.invocations.map((i) => i.runs), [["r3"]]);
  assert.equal(theirs.contracts?.length, 0);
});

test("the workers and the reset route reach the composer: more than one worker clears every bit, no reset route keeps v2", async (t) => {
  const two = await recorded(t, { workers: 2 });
  const blob = decodePayload(two.get("b1")!);
  assert.ok(blob.kind === "footprints");
  assert.deepEqual(blob.members.map((m) => m.isolation?.[0]?.flags), [[], []]);
  const noReset = await recorded(t, { contracts: { resetPath: null, teardownProven: false, resetBlind: false, contracts: null, direct: {} } });
  assert.equal(noReset.get("b1")![4], 2);
  const noDirect = await recorded(t, { contracts: { resetPath: RESET, teardownProven: true, resetBlind: true, contracts: ["e2e/contract.spec.ts"], direct: null } });
  assert.equal(noDirect.get("b1")![4], 2);
});
