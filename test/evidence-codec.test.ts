/**
 * The recording codec's payload, as Peeps reads it (`pr-impact/infrastructure/recording-codec.ts`).
 * `fixtures/evidence/recording-codec.golden.json` is Peeps' own golden file, copied
 * byte-identical (its sha256 is pinned below); the contract is the payload before gzip.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import { CODEC_FORMAT_VERSION, decodePayload, encodePayload, RECORDING_CODEC_VERSION, type RecordingBlob } from "../src/evidence/codec";
import { gzipRecording } from "../src/evidence/upload";

const GOLDEN = path.join(__dirname, "fixtures/evidence/recording-codec.golden.json");

test("a minimal fingerprint, byte by byte, with its global ids", () => {
  const value: RecordingBlob = { kind: "fingerprint", entities: [{ id: "fn:b", file: "file:a", layer: "browser", valueHash: "0102030405060708" }], global: ["file:a"] };
  const expected = [
    "50514952", // PQIR
    "01", // version
    "01", // fingerprint
    "02", "06" + Buffer.from("file:a").toString("hex"), "04" + Buffer.from("fn:b").toString("hex"), // dictionary
    "01", // one entity
    "01", "01", "00", "0102030405060708", // id 1, file index 0 + 1, browser, value hash
    "01", "00", // global: [0]
  ].join("");
  assert.equal(Buffer.from(encodePayload(value)).toString("hex"), expected);
});

test("minimal footprints, byte by byte: the browser, index lists as gaps, attempts by retry", () => {
  const value: RecordingBlob = {
    kind: "footprints",
    browser: { name: "chromium", version: "147.0.1" },
    universe: { layers: ["browser"], measured: ["code", "route"], loadedFiles: ["file:a"], ambient: [] },
    members: [{ run: "r1", attempts: [{ retry: 1, passed: true }, { retry: 0, passed: false }], partial: ["css"], tokens: ["route:/x", "file:a", "fn:b"] }],
  };
  const str = (s: string) => Buffer.from([s.length]).toString("hex") + Buffer.from(s).toString("hex");
  const expected = [
    "50514952", "01", "02",
    "03", str("file:a"), str("fn:b"), str("route:/x"),
    "01", str("chromium"), str("147.0.1"), // the browser that recorded, inline
    "01", // layers: browser
    "09", // measured: code (bit 0) and route (bit 3)
    "01", "00", // loadedFiles: [0]
    "00", // ambient: []
    "01", str("r1"),
    "02", "0000", "0101", // retry 0 failed, retry 1 passed
    "04", // partial: css (bit 2)
    "03", "00", "00", "00", // tokens: 0, 1, 2 as gaps
  ].join("");
  assert.equal(Buffer.from(encodePayload(value)).toString("hex"), expected);
});

test("the encoding is canonical: input order changes nothing, and a varint has one spelling", () => {
  const entities = Array.from({ length: 200 }, (_, i) => ({ id: `fn:${String(i).padStart(3, "0")}`, file: null, layer: null, valueHash: "00".repeat(8) }));
  const forward = encodePayload({ kind: "fingerprint", entities, global: [] });
  const reversed = encodePayload({ kind: "fingerprint", entities: [...entities].reverse(), global: [] });
  assert.deepEqual(forward, reversed);
  // 200 entries: the count is a two-byte varint.
  assert.equal(Buffer.from(forward.slice(6, 8)).toString("hex"), "c801");
});

test("what the server would refuse is refused here first", () => {
  const entity = { id: "fn:a", file: null, layer: null, valueHash: "00".repeat(8) };
  assert.throws(() => encodePayload({ kind: "fingerprint", entities: [entity, entity], global: [] }), /duplicate/);
  assert.throws(() => encodePayload({ kind: "fingerprint", entities: [{ ...entity, valueHash: "xyz" }], global: [] }), /valueHash/);
  assert.throws(() => encodePayload({ kind: "fingerprint", entities: [{ ...entity, id: "" }], global: [] }), /empty/);
  assert.throws(
    () => encodePayload({ kind: "footprints", browser: null, universe: { layers: [], measured: [], loadedFiles: [], ambient: [] }, members: [{ run: "r", attempts: [{ retry: 0, passed: true }, { retry: 0, passed: true }], partial: [], tokens: [] }] }),
    /duplicate/,
  );
});

test("a stored blob is gzip over the payload", () => {
  const value: RecordingBlob = { kind: "fingerprint", entities: [{ id: "fn:b", file: "file:a", layer: "server", valueHash: "0102030405060708" }], global: [] };
  assert.deepEqual(new Uint8Array(gunzipSync(gzipRecording(value))), encodePayload(value));
});

/** Peeps' copies, for the drift check when this checkout sits beside one (`PEEPS_FIXTURES` names another). */
const PEEPS_FIXTURES = process.env.PEEPS_FIXTURES ?? path.resolve(__dirname, "../../../peeps/.claude/worktrees/pqa-3201-codec-navigates/src/server/repo-backed/pr-impact/infrastructure/__fixtures__");
const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

const PINNED = {
  "recording-codec.golden.json": "31f723314f06e479f19aa7332f6c3e7a631640754a8adabf2263dbef3020519d",
  "impact-ids.vectors.json": "69fe402d5f2b8e77ccc5fb79d02c98891c2730bd03ed58ae6aecaf455fb5ed15",
};

test("the fixtures are Peeps' bytes: pinned here, and equal to Peeps' copies where they're on disk", () => {
  for (const [name, pinned] of Object.entries(PINNED)) {
    assert.equal(sha256(path.join(__dirname, "fixtures/evidence", name)), pinned, name);
    const peeps = path.join(PEEPS_FIXTURES, name);
    if (existsSync(peeps)) assert.equal(sha256(peeps), pinned, `Peeps' ${name} changed: copy it again`);
  }
});

interface Golden {
  version: number;
  cases: Array<{ name: string; value: RecordingBlob; payloadHex: string }>;
  invalid: Array<{ name: string; payloadHex: string }>;
}
const golden = JSON.parse(readFileSync(GOLDEN, "utf8")) as Golden;

test("Peeps' golden payloads, byte for byte, both ways, version 3 included (PQA-3201 A2)", () => {
  assert.equal(golden.version, CODEC_FORMAT_VERSION);
  assert.ok(golden.cases.some((row) => row.payloadHex.slice(8, 10) === "03"), "the golden has version 3 cases");
  for (const row of golden.cases) {
    // The writer is still 2: a version 3 value is encoded here only as one that could be written.
    assert.equal(Buffer.from(encodePayload(row.value, CODEC_FORMAT_VERSION, CODEC_FORMAT_VERSION)).toString("hex"), row.payloadHex, row.name);
    assert.deepEqual(decodePayload(Buffer.from(row.payloadHex, "hex")), row.value, row.name);
  }
});

/** Each refused payload's reason, so a regenerated row can't pass by failing for another (review Opus N6b). */
const REFUSALS: Record<string, string> = {
  "another magic": "bad magic",
  "version 4": "unknown version 4",
  "an unknown kind": "unknown kind 3",
  "a truncated payload": "count past the payload",
  "a trailing byte": "trailing bytes",
  "a dictionary out of order": "dictionary out of order",
  "an unreferenced dictionary entry": "unreferenced dictionary entry",
  "a non-canonical varint": "non-canonical integer",
  "a passed byte of 2": "bad passed byte",
  "an index past the dictionary": "index past the dictionary",
  "a browser byte of 2": "bad browser byte",
  "a global id past the dictionary": "index past the dictionary",
  "footprints v2: a partial member with no partial layers": "partial layers without partial kinds, or the reverse",
  "footprints v2: an unknown partial layer bit": "partialLayers: unknown bit",
  "footprints v2: no members": "version 2 footprints with no members",
  "v3: a version 3 fingerprint header on version 1 bytes": "truncated",
  "v3: footprints sections under a version 2 header": "trailing bytes",
  "v3: an unknown route flag": "flags: unknown bit",
  "v3: an unknown store access": "store access: unknown 4",
  "v3: an unknown guard bit": "guards: unknown bit",
  "v3: a closure budget byte of 2": "bad closure budget byte",
  "v3: harness components out of order": "harness: bad component 6",
  "v3: an unknown harness component": "harness: bad component 7",
  "v3: a harness digest byte of 2": "bad harness digest byte",
  "v3: an empty closure set": "an empty closure set",
  "v3: a closure set no route names": "a closure set no route names",
  "v3: a route naming a closure set past the list": "no closure set 1",
  "v3: closure sets out of order": "closure sets out of order",
  "v3: the same closure set twice": "closure sets out of order",
  "v3: routes out of order": "routes out of order",
  "v3: a closure entry that isn't file: or fn:": "closure entry not a file: or fn: the fingerprint names: out:o",
  "v3: a closure entry the fingerprint doesn't name": "closure entry not a file: or fn: the fingerprint names: file:x",
  "v3: a route id that isn't route:": "route id not route:: rnute:/a",
  "v3: an output that isn't an out: entity": "output not an out: entity: file:a",
  "v3: a consumer that isn't a route record": "consumer not a route record: out:o",
  "v3: a navigation target that isn't a route record": "navigate target not a route record: out:o",
  "v3: a closed world byte of 2": "bad closed world byte",
  "v3: a landed byte of 2": "bad landed byte",
  "v3: an unkeyed store": "store not a keyed store: id: store:1111111111111111111111111111111g",
  "v3: an unknown bound state": "bound: unknown state 3",
  "v3: an all_routes bound carrying routes": "bound: routes on a bound that isn't verified",
  "v3: an unqualified bound carrying routes": "bound: routes on a bound that isn't verified",
  "v3: an unknown all_routes cause": "bound: unknown cause 3",
  "v3: an unknown unqualified cause": "bound: unknown cause 16",
  "v3: isolation attempts out of order": "isolation attempts out of order",
  "v3: an unknown isolation bit": "isolation: unknown bit",
  "v3: a bound route that isn't route:": "bound route not route:: file:p",
  "v3: a producer that isn't file:": "producer not file:: route:/a",
  "v3: an unkeyed store in effects": "effects store not a keyed store: id: store:2222222222222222222222222222222z",
  "v3: an unkeyed inventory identity": "inventory not a keyed test: id: test:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbz",
  "v3: invocations out of order": "invocations out of order",
  "v3: a run in two invocations": "invocation: run r3 in two invocations",
  "v3: an invocation with no runs": "an invocation with no runs",
  "v3: a served byte of 2": "bad served byte",
  "v3: excess that isn't route:": "excess not route:: rnute:/a",
  "v3: an unknown qualification cause": "qualification: unknown cause 17",
  "v3: a qualification run past the members": "qualification: run past the members",
  "v3: a qualification file that isn't file:": "qualification file not file:: route:/c/*+",
  "v3: a qualified recording naming a file": "qualification: a qualified recording names a run or a file",
  "v3: the reserved unplaced route flag": "the unplaced route flag is reserved: an unplaced route has no record",
  "v3: a qualification file that is only its kind": "qualification file not file:: file: is only its kind",
  "v3: a route: entity with no record and no admission refusal": "route: entity with no route record: route:/zz",
  "v3: a count past the payload": "count past the payload",
};

test("every payload Peeps refuses is refused here too, for its named reason", () => {
  assert.deepEqual(golden.invalid.map((row) => row.name).sort(), Object.keys(REFUSALS).sort());
  for (const row of golden.invalid) {
    assert.throws(() => decodePayload(Buffer.from(row.payloadHex, "hex")), (error: Error) => error.message === `recording codec: ${REFUSALS[row.name]}`, row.name);
  }
});

test("the negotiated version is threaded in, and caps at the writer: with Peeps reading 3, every payload is today's bytes (PQA-3201 A2)", () => {
  const fingerprint: RecordingBlob = { kind: "fingerprint", entities: [{ id: "fn:b", file: "file:a", layer: "browser", valueHash: "0102030405060708" }], global: ["file:a"] };
  const footprints = (layered: boolean): RecordingBlob => ({
    kind: "footprints",
    browser: null,
    universe: { layers: ["browser"], measured: ["code"], loadedFiles: [], ambient: [] },
    members: [{ run: "r1", attempts: [{ retry: 0, passed: true }], partial: ["code"], ...(layered ? { partialLayers: ["browser" as const] } : {}), tokens: ["file:a"] }],
  });
  for (const value of [fingerprint, footprints(false), footprints(true)]) {
    const today = Buffer.from(encodePayload(value)).toString("hex");
    for (const negotiated of [2, 3]) assert.equal(Buffer.from(encodePayload(value, negotiated)).toString("hex"), today, `negotiated ${negotiated}`);
  }
  assert.equal(encodePayload(footprints(true), 3)[4], 2, "the writer is still 2");
  assert.equal(RECORDING_CODEC_VERSION, 2);
  // A value only a newer version encodes isn't sent to a reader that can't read it.
  assert.throws(() => encodePayload(footprints(true), 1), /needs version 2/);
  assert.equal(Buffer.from(encodePayload(footprints(false), 1)).toString("hex"), Buffer.from(encodePayload(footprints(false))).toString("hex"));
});

test("a version 3 value is never written while the writer is 2, whatever Peeps reads (PQA-3201 A2)", () => {
  const v3 = golden.cases.find((row) => row.payloadHex.slice(8, 10) === "03")!.value;
  assert.throws(() => encodePayload(v3, 3), /needs version 3/);
  assert.throws(() => encodePayload(v3, 2, 3), /needs version 3/);
});

test("the fixed store ids are Peeps' list (BUILD-PLAN §10)", () => {
  const { FIXED_STORE_IDS } = require("../src/evidence/server/bound-types") as typeof import("../src/evidence/server/bound-types");
  assert.deepEqual([...FIXED_STORE_IDS], (golden as unknown as { fixedStoreIds: string[] }).fixedStoreIds);
});

// Orchestrator ruling 1 (navigation direction): a route record's navigations, apart from its consumers.
test("a v3 route record carries its navigations after its consumers, route records only, and decodes them back", () => {
  const golden0 = golden.cases.find((row) => row.name === "v3: a fingerprint with routes, admission, budget and harness (hand-assembled)")!;
  const value = JSON.parse(JSON.stringify(golden0.value));
  const routes = value.routes as Array<{ id: string; navigates: string[] }>;
  assert.ok(routes.length >= 2);
  routes[0]!.navigates = [routes[1]!.id];
  const bytes = Buffer.from(encodePayload(value, CODEC_FORMAT_VERSION, CODEC_FORMAT_VERSION));
  assert.deepEqual((decodePayload(bytes) as typeof value).routes[0].navigates, [routes[1]!.id]);
  routes[0]!.navigates = ["route:/not-a-record"];
  assert.throws(() => encodePayload(value, CODEC_FORMAT_VERSION, CODEC_FORMAT_VERSION), /navigate target not a route record/);
});

// BUILD-PLAN §10 (2026-12-02 12:25, all_routes precision): a closed-world flag per tree, after the
// harness; and per member whether every own-host request landed on a recorded route, after its effects.
test("a v3 fingerprint carries closedWorld and a v3 member landedOnRecorded, both ways; neither without the other v3 parts", () => {
  const fingerprint = golden.cases.find((row) => row.value.kind === "fingerprint" && "routes" in row.value)!.value as Extract<RecordingBlob, { kind: "fingerprint" }>;
  for (const closedWorld of [true, false]) {
    const value = { ...fingerprint, closedWorld };
    assert.deepEqual(decodePayload(encodePayload(value, CODEC_FORMAT_VERSION, CODEC_FORMAT_VERSION)), value);
  }
  const { closedWorld: _, ...without } = { ...fingerprint, closedWorld: true };
  assert.throws(() => encodePayload(without, CODEC_FORMAT_VERSION, CODEC_FORMAT_VERSION), /recording codec/, "a v3 fingerprint without closedWorld");
  const footprints = golden.cases.find((row) => row.value.kind === "footprints" && "inventory" in row.value)!.value as Extract<RecordingBlob, { kind: "footprints" }>;
  const landed = { ...footprints, members: footprints.members.map((m, i) => ({ ...m, landedOnRecorded: i === 0 })) };
  assert.deepEqual(decodePayload(encodePayload(landed, CODEC_FORMAT_VERSION, CODEC_FORMAT_VERSION)), landed);
  const some = { ...landed, members: landed.members.map((m, i) => (i === 0 ? (({ landedOnRecorded: _l, ...rest }) => rest)(m) : m)) };
  if (landed.members.length > 1) assert.throws(() => encodePayload(some, CODEC_FORMAT_VERSION, CODEC_FORMAT_VERSION), /recording codec/, "on some members only");
});
