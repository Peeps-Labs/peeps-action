/**
 * What leaves the job: the head fingerprint before the announce (its receipt cited by the
 * announce), the footprints after the tests, then finalize. Any failure drops impact and
 * the job runs as it does today.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";

import { decodePayload, encodePayload } from "../src/evidence/codec";
import { fingerprintBuild } from "../src/evidence/fingerprint/rules";
import { parseProjectKey, tokenOf } from "../src/evidence/hash";
import { fingerprintRecording, footprintsRecording } from "../src/evidence/recording";
import { evidencePath, FINGERPRINT_PATH, uploadEvidence, uploadFingerprint, type EvidenceTransport } from "../src/evidence/upload";
import { BASE, nextBuild } from "./support/next-build";

const key = parseProjectKey(Buffer.alloc(32, 9).toString("hex"))!;
const files = nextBuild(BASE);
const fingerprint = fingerprintBuild({ files: [...files.keys()], read: (f) => files.get(f) ?? null, sourcePrefix: "" });

test("a fingerprint leaves as tokens only: no source path, function name or route in its bytes", () => {
  const blob = fingerprintRecording(fingerprint, key);
  assert.equal(blob.kind, "fingerprint");
  const text = Buffer.from(encodePayload(blob)).toString("latin1");
  for (const plain of ["LoginForm", "onSuccess", "src/app", "Badge", "sso", "turbopack", "node_modules"]) assert.ok(!text.includes(plain), plain);
});

test("each fingerprint entity carries its layer, its file's token and a keyed value hash", () => {
  const blob = fingerprintRecording(fingerprint, key);
  assert.equal(blob.kind, "fingerprint");
  const onSuccess = blob.entities.find((e) => e.id === tokenOf(key, "fn:browser:src/app/login/LoginForm.tsx:onSuccess"))!;
  assert.deepEqual([onSuccess.layer, onSuccess.file], ["browser", tokenOf(key, "file:src/app/login/LoginForm.tsx")]);
  assert.match(onSuccess.valueHash, /^[0-9a-f]{16}$/);
  const route = blob.entities.find((e) => e.id === tokenOf(key, "route:/sso"))!;
  assert.deepEqual([route.layer, route.file], ["server", null]);
  const css = blob.entities.find((e) => e.id === tokenOf(key, "css:src/components/common/Badge.module.css"))!;
  assert.deepEqual([css.layer, css.file], ["browser", tokenOf(key, "file:src/components/common/Badge.module.css")]);
  // The same build under another key shares no id and no value hash.
  const other = fingerprintRecording(fingerprint, parseProjectKey(Buffer.alloc(32, 1).toString("hex"))!);
  assert.equal(other.kind, "fingerprint");
  const ids = new Set(blob.entities.flatMap((e) => [e.id, e.valueHash]));
  assert.ok(other.entities.every((e) => !ids.has(e.id) && !ids.has(e.valueHash)));
});

test("footprints: one member per run, its attempts, partial and tokens; universe measured", () => {
  const blob = footprintsRecording(key, {
    layers: ["browser"],
    measured: ["code", "css", "route"],
    members: [
      { run: "run-2", attempts: [{ retry: 0, passed: false }, { retry: 1, passed: true }], evidence: [{ keys: ["fn:browser:a.ts:f", "file:a.ts"], paths: ["/cart"], partial: [], reasons: [] }, { keys: [], paths: ["/api/items"], partial: ["code"], reasons: ["target_lost"] }] },
      { run: "run-1", attempts: [{ retry: 0, passed: true }], evidence: [] },
    ],
  });
  assert.equal(blob.kind, "footprints");
  assert.deepEqual(blob.members.map((m) => [m.run, m.partial, m.tokens.length]), [
    ["run-2", ["code"], 4],
    // An attempt with no evidence at all proves nothing.
    ["run-1", ["code", "css", "route"], 0],
  ]);
});

function fakeTransport(answers: Record<string, unknown | Error>): EvidenceTransport & { calls: Array<{ path: string; body: unknown }> } {
  const calls: Array<{ path: string; body: unknown }> = [];
  const answer = (path: string) => {
    const found = Object.entries(answers).find(([prefix]) => path.startsWith(prefix))?.[1];
    if (found instanceof Error) return Promise.reject(found);
    return Promise.resolve(found ?? {});
  };
  return {
    calls,
    postBytes: (path, bytes) => {
      calls.push({ path, body: bytes });
      return answer(path);
    },
    postJson: (path, body) => {
      calls.push({ path, body });
      return answer(path);
    },
  };
}

test("the head fingerprint goes up before the announce, for its project, and its receipt comes back (contract §2)", async () => {
  const blob = fingerprintRecording(fingerprint, key);
  const digest = (await import("node:crypto")).createHash("sha256").update(encodePayload(blob)).digest("hex");
  const transport = fakeTransport({ [FINGERPRINT_PATH]: { uploadId: "up-1", digest } });
  const receipt = await uploadFingerprint(transport, { blob, projectId: "p1", base: "b".repeat(40), leg: "chromium", keyVersion: "V1", binding: "peeps-action@1/codec1/routes1" });
  assert.deepEqual(receipt, { uploadId: "up-1", digest });
  const [call] = transport.calls;
  const query = new URLSearchParams(call!.path.split("?")[1]);
  assert.deepEqual(Object.fromEntries(query), { projectId: "p1", protocolVersion: "2", binding: "peeps-action@1/codec1/routes1", keyVersion: "V1", digest, base: "b".repeat(40), leg: "chromium" });
  assert.deepEqual(new Uint8Array(gunzipSync(call!.body as Buffer)), encodePayload(blob));
});

test("base and leg go only when they're what the route takes", async () => {
  const transport = fakeTransport({ [FINGERPRINT_PATH]: { uploadId: "up-1" } });
  await uploadFingerprint(transport, { blob: fingerprintRecording(fingerprint, key), projectId: "p1", base: "", leg: "", keyVersion: "V1", binding: "x" });
  await uploadFingerprint(transport, { blob: fingerprintRecording(fingerprint, key), projectId: "p1", base: "not-a-sha", leg: "x".repeat(101), keyVersion: "V1", binding: "x" });
  for (const call of transport.calls) {
    const query = new URLSearchParams(call.path.split("?")[1]);
    assert.deepEqual([query.has("base"), query.has("leg")], [false, false], call.path);
  }
});

test("any failure uploading the fingerprint is no receipt, never a failed job", async () => {
  const blob = fingerprintRecording(fingerprint, key);
  const input = { blob, projectId: "p1", base: "b".repeat(40), leg: "chromium", keyVersion: "V1", binding: "x" };
  assert.equal(await uploadFingerprint(fakeTransport({ [FINGERPRINT_PATH]: new Error("Peeps → 409") }), input, () => {}), null);
  assert.equal(await uploadFingerprint(fakeTransport({ [FINGERPRINT_PATH]: { digest: "d" } }), input, () => {}), null);
  assert.equal(await uploadFingerprint(fakeTransport({ [FINGERPRINT_PATH]: { uploadId: "x".repeat(65) } }), input, () => {}), null);
  // Peeps read other bytes than these.
  assert.equal(await uploadFingerprint(fakeTransport({ [FINGERPRINT_PATH]: { uploadId: "up-1", digest: "0".repeat(64) } }), input, () => {}), null);
});

test("footprints go up in one request under the batch, which publishes (contract §4)", async () => {
  const transport = fakeTransport({ [evidencePath("batch-1")]: { status: "published" } });
  const members = Array.from({ length: 5 }, (_, i) => ({ run: `run-${i}`, attempts: [{ retry: 0, passed: true }], evidence: [{ keys: [`file:f${i}.ts`], paths: [], partial: [], reasons: [] }] }));
  const ok = await uploadEvidence(transport, { batchId: "batch-1", key, layers: ["browser"], measured: ["code", "css", "route"], members, browser: { name: "chromium", version: "147.0.1" } });
  assert.equal(ok, true);
  assert.deepEqual(transport.calls.map((c) => c.path), [`${evidencePath("batch-1")}?protocolVersion=2`]);
  const blob = decodePayload(gunzipSync(transport.calls[0]!.body as Buffer));
  assert.equal(blob.kind === "footprints" && blob.members.length, 5);
});

test("the job's tables go up as ambient tokens, both directions under one table id", async () => {
  const transport = fakeTransport({ [evidencePath("batch-1")]: { status: "published" } });
  const members = [{ run: "run-1", attempts: [{ retry: 0, passed: true }], evidence: [] }];
  const ambient = ["table:r:public.users", "table:w:public.users"];
  assert.equal(await uploadEvidence(transport, { batchId: "batch-1", key, layers: ["database"], measured: ["table"], members, ambient }), true);
  const blob = decodePayload(gunzipSync(transport.calls[0]!.body as Buffer));
  assert.ok(blob.kind === "footprints");
  assert.deepEqual(blob.universe.ambient, ambient.map((k) => tokenOf(key, k)).sort());
  assert.equal(new Set(blob.universe.ambient.map((t) => t.split(":")[2])).size, 1);
});

test("a refused upload, or more members than Peeps takes, records nothing", async () => {
  const members = (n: number) => Array.from({ length: n }, (_, i) => ({ run: `run-${i}`, attempts: [{ retry: 0, passed: true }], evidence: [] }));
  const refused = fakeTransport({ [evidencePath("batch-1")]: new Error("Peeps → 409") });
  assert.equal(await uploadEvidence(refused, { batchId: "batch-1", key, layers: ["browser"], measured: ["code"], members: members(2) }, () => {}), false);
  const tooMany = fakeTransport({});
  assert.equal(await uploadEvidence(tooMany, { batchId: "batch-1", key, layers: ["browser"], measured: ["code"], members: members(16_001) }, () => {}), false);
  assert.deepEqual(tooMany.calls, []);
});

test("loaded files leave keyed, like every other token", () => {
  const blob = footprintsRecording(key, { layers: ["browser"], measured: ["code"], members: [], loadedFiles: ["file:src/lib/date.ts"] });
  assert.equal(blob.kind, "footprints");
  assert.deepEqual(blob.universe.loadedFiles, [tokenOf(key, "file:src/lib/date.ts")]);
});

test("the fingerprint names its global ids: the Next runtime and routing, keyed", () => {
  const blob = fingerprintRecording(fingerprint, key);
  assert.equal(blob.kind, "fingerprint");
  if (blob.kind !== "fingerprint") return;
  assert.deepEqual(blob.global, [tokenOf(key, "file:node_modules/next/dist/server/runtime.js"), tokenOf(key, "out:routes-manifest.json")].sort());
  assert.ok(blob.global.every((id) => blob.entities.some((e) => e.id === id)));
});

test("the footprints carry the browser build that recorded, or none", () => {
  const recorded = footprintsRecording(key, { layers: ["browser"], measured: ["code"], members: [], browser: { name: "chromium", version: "147.0.7727.15" } });
  assert.equal(recorded.kind === "footprints" && JSON.stringify(recorded.browser), JSON.stringify({ name: "chromium", version: "147.0.7727.15" }));
  const unknown = footprintsRecording(key, { layers: ["browser"], measured: ["code"], members: [] });
  assert.equal(unknown.kind === "footprints" && unknown.browser, null);
});

test("ambient code leaves keyed, like every other token (PQA-3201 PR 3)", () => {
  const blob = footprintsRecording(key, { layers: ["server"], measured: ["code"], members: [], ambient: ["fn:server:src/app/api/heartbeat/route.ts:GET", "file:src/app/api/heartbeat/route.ts"] });
  assert.equal(blob.kind, "footprints");
  assert.deepEqual(blob.universe.ambient, [tokenOf(key, "fn:server:src/app/api/heartbeat/route.ts:GET"), tokenOf(key, "file:src/app/api/heartbeat/route.ts")]);
  const none = footprintsRecording(key, { layers: ["browser"], measured: ["code"], members: [] });
  assert.deepEqual(none.kind === "footprints" && none.universe.ambient, []);
});

test("codec 2: each member says which layers its partial holds for; codec 1 doesn't (PQA-3430)", () => {
  const members = [
    { run: "r1", attempts: [{ retry: 0, passed: true }], evidence: [{ keys: ["file:a.ts"], paths: [], partial: ["code" as const], layers: ["browser" as const], reasons: ["coverage_missing"] }] },
    { run: "r2", attempts: [{ retry: 0, passed: true }], evidence: [{ keys: ["file:a.ts"], paths: [], partial: [], reasons: [] }] },
  ];
  const v2 = footprintsRecording(key, { layers: ["browser", "server"], measured: ["code"], members, codecVersion: 2 });
  assert.deepEqual(v2.kind === "footprints" && v2.members.map((m) => m.partialLayers), [["browser"], []]);
  const v1 = footprintsRecording(key, { layers: ["browser", "server"], measured: ["code"], members });
  assert.deepEqual(v1.kind === "footprints" && v1.members.map((m) => "partialLayers" in m), [false, false]);
});

test("the fingerprint upload encodes at the negotiated version: with Peeps reading 3 and the writer at 2, its bytes are today's (PQA-3201 A2)", async () => {
  const blob = fingerprintRecording(fingerprint, key);
  const sent = async (codecVersion?: number) => {
    const transport = fakeTransport({ [FINGERPRINT_PATH]: { uploadId: "up-1" } });
    await uploadFingerprint(transport, { blob, projectId: "p1", base: "", leg: "", keyVersion: "V1", binding: "x", codecVersion });
    return Buffer.from(gunzipSync(transport.calls[0]!.body as Buffer)).toString("hex");
  };
  const today = Buffer.from(encodePayload(blob)).toString("hex");
  assert.deepEqual([await sent(), await sent(2), await sent(3)], [today, today, today]);
});

test("footprints keep each member's partial layers for any reader of 2 or newer (PQA-3201 A2)", () => {
  const members = [{ run: "r1", attempts: [{ retry: 0, passed: true }], evidence: [{ keys: ["file:a.ts"], paths: [], partial: ["code" as const], layers: ["browser" as const], reasons: ["x"] }] }];
  const v3 = footprintsRecording(key, { layers: ["browser"], measured: ["code"], members, codecVersion: 3 });
  const v2 = footprintsRecording(key, { layers: ["browser"], measured: ["code"], members, codecVersion: 2 });
  assert.deepEqual(encodePayload(v3, 3), encodePayload(v2, 2));
});

test("a v3 fingerprint keys every route, closure, output, consumer and store id under the project key (PQA-3201 A2)", async () => {
  const { fingerprintRecording: compose } = await import("../src/evidence/recording");
  const closures = {
    routes: [
      { id: "route:/sso", closure: ["file:src/app/sso/page.tsx", "file:src/lib/traced-only.ts"], outputs: ["out:server/app/sso.html"], consumers: ["route:/api/items", "route:/gone"], navigates: ["route:/api/items", "route:/gone"], flags: ["prerendered" as const] },
      { id: "route:/api/items", closure: ["file:src/app/sso/page.tsx"], outputs: [], consumers: [], navigates: [], flags: [] },
    ],
    admission: [],
    closureBudgetExceeded: false,
    unplaced: [],
  };
  const states = new Map([["route:/api/items", { stores: [], guards: [] }], ["route:/sso", { stores: [{ id: "store:process:variant", access: "reader" as const }, { id: "store:*", access: "writer" as const }], guards: ["shared_state" as const] }]]);
  const harness = [{ component: "workers" as const, digest: "0011223344556677" }];
  const blob = compose(fingerprint, key, { closures, states, harness, closedWorld: true });
  assert.equal(blob.kind, "fingerprint");
  if (blob.kind !== "fingerprint") return;
  // Only what Peeps can check: closure entries the fingerprint names, out: entities, consumers that are records.
  const sso = blob.routes!.find((r) => r.id === tokenOf(key, "route:/sso"))!;
  assert.deepEqual(blob.routes!.length, 2);
  assert.deepEqual([sso].map((r) => ({ ...r, closure: r.closure.map((at) => blob.closureSets![at]) })), [
    {
      id: tokenOf(key, "route:/sso"),
      closure: [[tokenOf(key, "file:src/app/sso/page.tsx")]],
      outputs: [],
      consumers: [tokenOf(key, "route:/api/items")],
      navigates: [tokenOf(key, "route:/api/items")],
      flags: ["prerendered"],
      stores: [
        { id: tokenOf(key, "store:process:variant"), access: "reader" },
        { id: tokenOf(key, "store:*"), access: "writer" },
      ],
      guards: ["shared_state"],
    },
  ]);
  assert.match(tokenOf(key, "store:*"), /^store:[0-9a-f]{32}$/);
  assert.deepEqual([blob.admission, blob.closureBudgetExceeded, blob.harness, blob.closedWorld], [[], false, harness, true]);
  assert.ok(!JSON.stringify(blob).includes("sso"), "no plaintext leaves");
  // It encodes as version 3 once the writer is 3, and reads back as itself.
  const { decodePayload: decode } = await import("../src/evidence/codec");
  const bytes = encodePayload(blob, 3, 3);
  assert.equal(bytes[4], 3);
  assert.deepEqual(decode(bytes).kind === "fingerprint" && (decode(bytes) as typeof blob).routes!.length, 2);
  // Without every route's state there is no v3 section: the fingerprint stays at version 1.
  const partial = compose(fingerprint, key, { closures, states: new Map(), harness, closedWorld: true });
  assert.equal("routes" in partial, false);
  assert.equal(encodePayload(partial)[4], 1);
});

test("closures factor into sets: ids every route shares are one set, each route names the sets that make its closure (PQA-3201 A2)", async () => {
  const { closureSetsOf } = await import("../src/evidence/recording");
  const closures = [["shared:a", "shared:b", "own:1"], ["shared:a", "shared:b", "own:2", "pair:x"], ["shared:a", "shared:b", "pair:x"]];
  const { sets, byRoute } = closureSetsOf(closures);
  closures.forEach((closure, i) => assert.deepEqual(byRoute[i]!.flatMap((at) => sets[at]!).sort(), [...closure].sort(), `route ${i}`));
  assert.equal(sets.length, 4, "shared, own:1, own:2, pair");
  assert.ok(sets.every((set) => set.length > 0));
});

test("with no admission refusal, a route: entity the closures miss keeps the fingerprint at version 1; a build over its budget says so as admission bit 7 (S1 N2, BUILD-PLAN §10)", async () => {
  const { fingerprintRecording: compose } = await import("../src/evidence/recording");
  const routeEntities = [...fingerprint.entities.keys()].filter((id) => id.startsWith("route:"));
  assert.ok(routeEntities.length > 0);
  const missing = compose(fingerprint, key, { closures: { routes: [], admission: [], closureBudgetExceeded: false, unplaced: [] }, states: new Map(), harness: [], closedWorld: true });
  assert.equal("routes" in missing, false);
  const over = compose(fingerprint, key, { closures: { routes: [], admission: ["closure_over_budget"], closureBudgetExceeded: true, unplaced: [] }, states: new Map(), harness: [], closedWorld: true });
  assert.ok(over.kind === "fingerprint" && over.routes?.length === 0 && over.closureBudgetExceeded === true);
  assert.equal(encodePayload(over, 3, 3)[4], 3);
  // An admission bit lifts it: a proxy's fingerprint carries no records, and is version 3.
  const proxy = compose(fingerprint, key, { closures: { routes: [], admission: ["proxy"], closureBudgetExceeded: false, unplaced: [] }, states: new Map(), harness: [], closedWorld: true });
  assert.deepEqual(proxy.kind === "fingerprint" && proxy.routes, []);
  assert.equal(proxy.kind === "fingerprint" && proxy.closedWorld, false, "a proxy runs before every route: never a closed world");
  assert.equal(over.kind === "fingerprint" && over.closedWorld, true);
  assert.equal(encodePayload(proxy, 3, 3)[4], 3);
});

test("v3 footprints: each member's bound, isolation, producers and effects, and the recording's inventory, contracts, invocations and qualification, keyed; all or none (PQA-3201 A4)", async () => {
  const { footprintsRecording: compose } = await import("../src/evidence/recording");
  const { identityToken } = await import("../src/evidence/hash");
  const members = [
    { run: "r1", attempts: [{ retry: 0, passed: true }], evidence: [{ keys: ["file:a.ts"], paths: [], partial: [], reasons: [] }] },
    { run: "r2", attempts: [{ retry: 0, passed: true }], evidence: [{ keys: [], paths: [], partial: [], reasons: [] }] },
  ];
  const identity = { path: "tests/a.spec.ts", titlePath: ["a"], project: "chromium", repeat: 0 };
  const v3 = {
    bounds: new Map([["r1", { state: "verified" as const, routes: ["/c/:id", "/api/x"] }], ["r2", { state: "all_routes" as const, cause: "script" as const }]]),
    isolation: new Map([["r1", [{ retry: 0, repeatEachIndex: 0, flags: ["reset_first" as const] }]], ["r2", [{ retry: 0, repeatEachIndex: 0, flags: [] }]]]),
    producers: new Map([["r1", ["file:app/api/x/route.ts"]], ["r2", []]]),
    effects: new Map([["r1", { writes: ["store:process:*"], reads: ["store:db"] }], ["r2", { writes: [], reads: [] }]]),
    landed: new Map([["r1", true], ["r2", false]]),
    inventory: [identity],
    contracts: ["r2"],
    invocations: [{ runs: ["r1", "r2"], excess: ["/api/x"], servedUnexplained: false }],
    qualification: { cause: null, run: null, file: null },
  };
  const blob = compose(key, { layers: ["browser", "server"], measured: ["code", "route"], members, codecVersion: 3, v3 });
  assert.equal(blob.kind, "footprints");
  if (blob.kind !== "footprints") return;
  const r1 = blob.members.find((m) => m.run === "r1")!;
  assert.deepEqual(r1.bound, { state: "verified", routes: [tokenOf(key, "route:/c/:id"), tokenOf(key, "route:/api/x")] });
  assert.deepEqual(r1.producers, [tokenOf(key, "file:app/api/x/route.ts")]);
  assert.deepEqual(r1.effects, { writes: [tokenOf(key, "store:process:*")], reads: [tokenOf(key, "store:db")] });
  assert.equal(r1.landedOnRecorded, true);
  assert.equal(blob.members.find((m) => m.run === "r2")!.landedOnRecorded, false);
  assert.deepEqual(blob.members.find((m) => m.run === "r2")!.bound, { state: "all_routes", cause: "script" });
  assert.deepEqual(blob.inventory, [identityToken(key, identity)]);
  assert.deepEqual(blob.invocations, [{ runs: ["r1", "r2"], excess: [tokenOf(key, "route:/api/x")], servedUnexplained: false }]);
  // A member with no isolation evidence is a part missing: version 2, never "none" (A12).
  const missing = compose(key, { layers: ["browser", "server"], measured: ["code", "route"], members, codecVersion: 3, v3: { ...v3, isolation: new Map([["r1", v3.isolation.get("r1")!]]) } });
  assert.ok(missing.kind === "footprints" && !("inventory" in missing));
  // It encodes as version 3 once the writer is 3; with the writer at 2 it is refused, so the job sends v2.
  assert.equal(encodePayload(blob, 3, 3)[4], 3);
  // Missing a part, or one member's effects: no v3 sections at all, never an empty one read as none.
  for (const missing of [{ ...v3, inventory: undefined }, { ...v3, effects: new Map([["r1", { writes: [], reads: [] }]]) }]) {
    const partial = compose(key, { layers: ["browser"], measured: ["code"], members, codecVersion: 3, v3: missing });
    assert.equal(partial.kind === "footprints" && "inventory" in partial, false);
  }
});

test("legacy payloads are A1's bytes, pinned, whatever Peeps reads (review sol P2-10)", async () => {
  const { createHash } = await import("node:crypto");
  const { fingerprintRecording: fp, footprintsRecording: fps } = await import("../src/evidence/recording");
  const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
  const members = [{ run: "r1", attempts: [{ retry: 0, passed: true }], evidence: [{ keys: ["file:a.ts"], paths: ["/x"], partial: ["code" as const], layers: ["browser" as const], reasons: ["x"] }] }];
  // Digests taken at A1 (28e0ea3), before any A2 change.
  for (const negotiated of [2, 3]) {
    assert.equal(sha(encodePayload(fp(fingerprint, key), negotiated)), "e7ed35c96eadeda81ed6b498ac65fc418eb572b3ed1cae517287d99a35a7129a");
    assert.equal(sha(encodePayload(fps(key, { layers: ["browser", "server"], measured: ["code"], members, codecVersion: 2 }), negotiated)), "04db56c4188e4dfe6c92c488bb67e18ddbe6ab4d6043cfc7a163067d720333dc");
  }
  assert.equal(sha(encodePayload(fps(key, { layers: ["browser"], measured: ["code"], members }))), "e63141923a153b5e0dbe4d7e04505b77060797448b9e27ef9b41b3deb4667d96");
});

test("the action's own encoder refuses what Peeps' checkV3 refuses: a kind-only id, the reserved unplaced flag, an unrecorded route: entity (review opus #9)", async () => {
  const { fingerprintRecording: compose } = await import("../src/evidence/recording");
  const closures = { routes: [{ id: "route:/sso", closure: ["file:src/app/sso/page.tsx"], outputs: [], consumers: [], navigates: [], flags: [] as never[] }], admission: [] as never[], closureBudgetExceeded: false, unplaced: [] };
  const blob = compose(fingerprint, key, { closures, states: new Map([["route:/sso", { stores: [], guards: [] }]]), harness: [], closedWorld: false });
  assert.ok(blob.kind === "fingerprint" && blob.routes);
  if (blob.kind !== "fingerprint") return;
  assert.doesNotThrow(() => encodePayload(blob, 3, 3));
  assert.throws(() => encodePayload({ ...blob, routes: blob.routes!.map((r) => ({ ...r, consumers: ["route:"] })) }, 3, 3), /only its kind/);
  assert.throws(() => encodePayload({ ...blob, routes: blob.routes!.map((r) => ({ ...r, flags: ["unplaced" as const] })) }, 3, 3), /reserved/);
  assert.throws(() => encodePayload({ ...blob, routes: [] }, 3, 3), /no route record/);
});

test("attribution's verdict reaches the upload: with a v3 writer and every part, the refusal is in the footprints; at writer 2, today's bytes (review sol 17)", async () => {
  const members = [{ run: "r1", attempts: [{ retry: 0, passed: true }], evidence: [{ keys: ["file:a.ts"], paths: [], partial: [], reasons: [] }] }];
  const v3 = {
    bounds: new Map([["r1", { state: "verified" as const, routes: ["/a"] }]]),
    producers: new Map([["r1", []]]),
    effects: new Map([["r1", { writes: [], reads: [] }]]),
    landed: new Map([["r1", true]]),
    isolation: new Map([["r1", [{ retry: 0, repeatEachIndex: 0, flags: [] }]]]),
    inventory: [],
    contracts: [],
    invocations: [{ runs: ["r1"], excess: [], servedUnexplained: true }],
    qualification: { cause: "served_unexplained" as const, run: null, file: null },
  };
  const sent = async (writer: number) => {
    const transport = fakeTransport({ [evidencePath("b1")]: { status: "published" } });
    await uploadEvidence(transport, { batchId: "b1", key, layers: ["browser"], measured: ["code"], members, codecVersion: 3, v3, writer });
    return gunzipSync(transport.calls[0]!.body as Buffer);
  };
  const v3Bytes = await sent(3);
  assert.equal(v3Bytes[4], 3);
  const decoded = decodePayload(v3Bytes);
  assert.deepEqual(decoded.kind === "footprints" && decoded.qualification, { cause: "served_unexplained", run: null, file: null });
  const today = await sent(2);
  assert.equal(today[4], 2);
});

// Review (Opus B1): navigates crosses the scanner's process boundary whole.
test("factor and unfactor keep each route's navigates", async () => {
  const { factor, unfactor } = await import("../src/evidence/enrich-wire");
  const closures = {
    routes: [
      { id: "route:/a", closure: ["file:a.ts"], outputs: [], consumers: [], navigates: ["route:/b"], flags: [] },
      { id: "route:/b", closure: ["file:a.ts"], outputs: [], consumers: ["route:/a"], navigates: [], flags: [] },
    ],
    admission: [],
    closureBudgetExceeded: false,
    unplaced: [],
  };
  assert.deepEqual(unfactor(JSON.parse(JSON.stringify(factor(closures)))), closures);
});
