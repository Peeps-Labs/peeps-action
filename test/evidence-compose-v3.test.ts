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
    invocations: [{ log: { state: "ok", lines: [reset, line(1, "/a", 105), { ...reset, seq: 2, startMs: 131, endMs: 132 }], probes: 0, inFlight: 0, overflow: false }, tests: ["t1", "t2"], buildChanged: false }],
    isolation: { resetPath: "/api/bench/test-reset", workers: 1 },
    states: [{ route: "route:/a", stores: [{ id: "store:process:cart", access: "writer" }], guards: [] }],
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
  assert.deepEqual(parts.effects.get("r2"), { writes: ["store:*"], reads: ["store:*"] }, "an all-routes test can write every store");
  const blob = compose(parts);
  assert.ok("inventory" in blob && "contracts" in blob, JSON.stringify(Object.keys(blob)));
  assert.equal(encodePayload(blob, 3, 3)[4], 3);
});

test("any part missing keeps version 2: no inventory, no contracts read, no request log, no route states", () => {
  for (const [name, overrides] of Object.entries<Partial<ComposeInput>>({
    inventory: { inventory: null },
    contracts: { contractFiles: null },
    "request log": { invocations: [{ log: null, tests: ["t1", "t2"], buildChanged: false }] },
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
  const parts = composeV3Parts({ ...base, records });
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
  const parts = composeV3Parts({ ...base, records });
  assert.deepEqual(parts.isolation.get("r2"), []);
  assert.ok("inventory" in compose(parts));
  // With no log for its invocation, nothing is read: still missing.
  const noLog = composeV3Parts({ ...base, records, invocations: [{ log: null, tests: ["t1", "t2"] }] });
  assert.equal(noLog.isolation.has("r2"), false);
});

test("the ambient invocation (no runs) isn't written: the codec refuses an invocation with no runs; what it served is in the verdict already (A12 acceptance)", () => {
  const base = input();
  const parts = composeV3Parts({ ...base, attributed: { ...base.attributed, result: { ...base.attributed.result, invocations: [{ runs: [], excess: [], servedUnexplained: false }, ...base.attributed.result.invocations] } } });
  assert.deepEqual(parts.invocations, base.attributed.result.invocations);
  assert.equal(encodePayload(compose(parts), 3, 3)[4], 3);
});
