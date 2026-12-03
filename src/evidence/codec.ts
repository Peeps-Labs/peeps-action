/**
 * The recording codec's payload, as Peeps defines and reads it
 * (`src/server/repo-backed/pr-impact/infrastructure/recording-codec.ts`, version 1; its
 * golden fixture is the contract). A stored blob is gzip over this (`upload.ts`). Pure.
 *
 * Every integer is an unsigned LEB128 varint unless named `u8`; a string is a varint
 * byte length then its UTF-8 bytes, never empty. Magic `PQIR`, version u8, kind u8
 * (1 fingerprint, 2 footprints), a dictionary of every string strictly ascending by
 * bytes, then the body. An index list is a count, then ascending dictionary indexes,
 * each as its gap from the previous less one.
 *
 * Fingerprint: entities ascending by id, each id, file (0 for none, else index + 1),
 * layer u8 (255 none) and an 8-byte value hash; then `global`, an index list of the ids
 * whose change means everything. Footprints: the browser that recorded (u8 0 for none,
 * or 1 then its name and full version as strings), layers and measured as u8 bitmasks,
 * loadedFiles and ambient index lists, then members ascending by run, each its
 * run, attempts ascending by retry (retry, passed u8), partial u8 bitmask and tokens.
 * Version 2 (PQA-3430) is footprints whose members carry `partialLayers`, a u8 bitmask
 * over the layers after `partial`, 0 exactly when `partial` is; a fingerprint, and
 * footprints without them, stay version 1, so each value has one encoding.
 * `decodePayload` refuses every other encoding, as Peeps' reader does.
 *
 * Version 3 (PQA-3201 verified selection, BUILD-PLAN §2.1) adds sections to both kinds, laid
 * out in the header of Peeps' `recording-codec.ts`: the fingerprint's routes (closure,
 * outputs, consumers, navigates, flags, stores, guards), admission, closure budget, harness and the
 * closed-world byte (u8 0/1); each footprints member's bound, isolation, producers, effects and its
 * landed-on-recorded byte (u8 0/1), then the inventory,
 * contracts, invocations and qualification. A value without them keeps its version 1 or 2
 * encoding. This encodes and decodes version 3 (its golden cases pass both ways), but writes
 * it only once the writer constant says so and Peeps reads it.
 *
 * Version 3 kinds and references are checked on both sides (`checkV3`, as Peeps' reader): a
 * closure entry is a `file:`/`fn:` the fingerprint names; a route record's id is `route:`; an
 * output is an `out:` entity; a consumer is another route record; a store is `store:` and 32
 * hex; inventory ids are `test:` and 32 hex; bound routes and excess are `route:`; producers
 * and the qualification's file are `file:`. Version 3 strings keep a leading BOM; every list's
 * count is refused when it is longer than the bytes left.
 */
import type { EvidenceKind } from "./port";
import {
  ADMISSION_FLAGS,
  ALL_ROUTES_CAUSES,
  GUARD_FLAGS,
  HARNESS_COMPONENTS,
  ISOLATION_FLAGS,
  QUALIFICATION_CAUSES,
  ROUTE_FLAGS,
  STORE_ACCESS,
  type AdmissionFlag,
  type AttemptIsolation,
  type HarnessDigest,
  type RecordedInvocation,
  type RecordingQualification,
  type RouteState,
  type RouteFlag,
  type TestBound,
  type TestEffects,
} from "./server/bound-types";

/** The newest version this writes; Peeps' preflight says which it reads (`collect.codecVersions`). */
export const RECORDING_CODEC_VERSION = 2;
/** The newest version this codec can encode and decode: Peeps' golden fixture's. Writing it waits on the writer above. */
export const CODEC_FORMAT_VERSION = 3;
/** In Peeps' order: a bitmask's bit is the index. */
export const LAYERS = ["browser", "server", "worker_thread", "worker_process", "build", "database"] as const;
export const EVIDENCE_KINDS: readonly EvidenceKind[] = ["code", "out", "css", "route", "table"];
export type Layer = (typeof LAYERS)[number];

export interface FingerprintEntity {
  id: string;
  file: string | null;
  layer: Layer | null;
  /** 8 bytes, in hex. */
  valueHash: string;
}

export interface RecordedMember {
  /** The Peeps run id the announce gave this test's run. */
  run: string;
  attempts: Array<{ retry: number; passed: boolean }>;
  partial: EvidenceKind[];
  /** Version 2: the layers its partial kinds hold for. Absent: every layer. */
  partialLayers?: Layer[];
  tokens: string[];
  /** Version 3: every one of these, on every member, or none of them. */
  bound?: TestBound;
  /** Per attempt, keyed by `(retry, repeatEachIndex)`. */
  isolation?: AttemptIsolation[];
  /** The `file:` ids of the producer modules whose output the test follows. */
  producers?: string[];
  effects?: TestEffects;
  /** Every own-host request of every attempt matched a fingerprint route record (all_routes precision). */
  landedOnRecorded?: boolean;
}

export type RecordingBlob =
  | {
      kind: "fingerprint";
      entities: FingerprintEntity[];
      global: string[];
      /** Version 3: all five, or none. Each distinct set of build-closure ids, once; a route names the sets whose union is its closure. */
      closureSets?: string[][];
      /** One record per `route:` entity, every route. */
      routes?: RecordedRoute[];
      admission?: AdmissionFlag[];
      closureBudgetExceeded?: boolean;
      harness?: HarnessDigest[];
      /** The app is served by Next itself, with no custom server, start wrapper, middleware or proxy: proven, else false. */
      closedWorld?: boolean;
    }
  | {
      kind: "footprints";
      browser: { name: string; version: string } | null;
      universe: { layers: Layer[]; measured: EvidenceKind[]; loadedFiles: string[]; ambient: string[] };
      members: RecordedMember[];
      /** Version 3: all four, or none, with every member's version 3 fields. The exact-base inventory, as keyed `test:` ids. */
      inventory?: string[];
      /** The member runs that are isolation-contract tests. */
      contracts?: string[];
      invocations?: RecordedInvocation[];
      qualification?: RecordingQualification;
    };

/** A route as fingerprint version 3 stores it: its closure as positions in `closureSets`. */
export interface RecordedRoute extends RouteState {
  id: string;
  closure: number[];
  outputs: string[];
  consumers: string[];
  /** The route records its code navigates to (a link, a form, the router, a redirect): followed only towards them. */
  navigates: string[];
  flags: RouteFlag[];
}

type Fingerprint = Extract<RecordingBlob, { kind: "fingerprint" }>;
type Footprints = Extract<RecordingBlob, { kind: "footprints" }>;

const FINGERPRINT_V3 = ["closureSets", "routes", "admission", "closureBudgetExceeded", "harness", "closedWorld"] as const;
const FOOTPRINTS_V3 = ["inventory", "contracts", "invocations", "qualification"] as const;
const MEMBER_V3 = ["bound", "isolation", "producers", "effects", "landedOnRecorded"] as const;

const MAGIC = [0x50, 0x51, 0x49, 0x52];
const NO_LAYER = 255;
const MAX_STRING_BYTES = 4096;

const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));

function fail(message: string): never {
  throw new Error(`recording codec: ${message}`);
}

function ascending<T>(items: readonly T[], compare: (a: T, b: T) => number, what: string): T[] {
  const sorted = [...items].sort(compare);
  for (let i = 1; i < sorted.length; i++) if (compare(sorted[i - 1]!, sorted[i]!) === 0) fail(`duplicate ${what}`);
  return sorted;
}

/** Whether `value` carries all of `fields` (true), none (false), or some (refused). */
function carries(value: object, fields: readonly string[], what: string): boolean {
  const present = fields.filter((field) => (value as Record<string, unknown>)[field] !== undefined).length;
  if (present > 0 && present < fields.length) fail(`${what}: some version 3 fields without the rest`);
  return present > 0;
}

/** Two ascending index lists, element by element; a prefix first. */
function byIndexes(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

const KEYED_TEST = /^test:[0-9a-f]{32}$/;
const KEYED_STORE = /^store:[0-9a-f]{32}$/;
const kindOf = (id: string) => id.slice(0, id.indexOf(":") + 1);
/** `route:` or `file:` with nothing after it: a kind, not an id. */
const kindOnly = (id: string) => kindOf(id) !== "" && id === kindOf(id);

/** Version 3's kinds and references, as Peeps' `checkV3` reads them. */
function checkV3(value: RecordingBlob): void {
  const every = (ids: readonly string[], ok: (id: string) => boolean, what: string) => {
    for (const id of ids) {
      if (kindOnly(id)) fail(`${what}: ${id} is only its kind`);
      if (!ok(id)) fail(`${what}: ${id.slice(0, 80)}`);
    }
  };
  if (value.kind === "fingerprint") {
    const entities = new Set(value.entities.map((entity) => entity.id));
    const named = new Set(entities);
    for (const entity of value.entities) if (entity.file) named.add(entity.file);
    const routeIds = new Set(value.routes!.map((route) => route.id));
    for (const set of value.closureSets!) every(set, (id) => (kindOf(id) === "file:" || kindOf(id) === "fn:") && named.has(id), "closure entry not a file: or fn: the fingerprint names");
    for (const route of value.routes!) {
      every([route.id], (id) => kindOf(id) === "route:", "route id not route:");
      every(route.outputs, (id) => kindOf(id) === "out:" && entities.has(id), "output not an out: entity");
      every(route.consumers, (id) => routeIds.has(id), "consumer not a route record");
      every(route.navigates, (id) => routeIds.has(id), "navigate target not a route record");
      every(route.stores.map((store) => store.id), (id) => KEYED_STORE.test(id), "store not a keyed store: id");
      // An unplaced route has no record: the flag is reserved, `route_unplaced` admission says it.
      if (route.flags.includes("unplaced")) fail("the unplaced route flag is reserved: an unplaced route has no record");
    }
    // With no admission refusal, every `route:` entity has a record.
    if (value.admission!.length === 0) every(value.entities.map((entity) => entity.id).filter((id) => kindOf(id) === "route:"), (id) => routeIds.has(id), "route: entity with no route record");
    return;
  }
  every(value.inventory!, (id) => KEYED_TEST.test(id), "inventory not a keyed test: id");
  for (const member of value.members) {
    if (member.bound?.state === "verified") every(member.bound.routes, (id) => kindOf(id) === "route:", "bound route not route:");
    every(member.producers!, (id) => kindOf(id) === "file:", "producer not file:");
    every([...member.effects!.writes, ...member.effects!.reads], (id) => KEYED_STORE.test(id), "effects store not a keyed store: id");
  }
  for (const invocation of value.invocations!) every(invocation.excess, (id) => kindOf(id) === "route:", "excess not route:");
  const file = value.qualification!.file;
  if (file !== null) every([file], (id) => kindOf(id) === "file:", "qualification file not file:");
}

/**
 * Version 3 exactly when the version 3 sections are there; else version 2 exactly when
 * footprints' members carry partial layers: all of them, or none.
 */
function versionOf(value: RecordingBlob): number {
  if (value.kind === "fingerprint") return carries(value, FINGERPRINT_V3, "fingerprint") ? 3 : 1;
  const v3 = carries(value, FOOTPRINTS_V3, "footprints");
  for (const member of value.members) if (carries(member, MEMBER_V3, "member") !== v3) fail("version 3 fields on some members only");
  const layered = value.members.filter((m) => m.partialLayers !== undefined).length;
  if (layered > 0 && layered < value.members.length) fail("partial layers on some members only");
  if (v3 && layered < value.members.length) fail("version 3 members without partial layers");
  if (v3) return 3;
  return layered > 0 ? 2 : 1;
}

function bitmask<T>(vocabulary: readonly T[], values: readonly T[], what: string): number {
  let mask = 0;
  for (const value of values) {
    const index = vocabulary.indexOf(value);
    if (index < 0) fail(`${what}: unknown ${String(value)}`);
    mask |= 1 << index;
  }
  return mask;
}

/**
 * `version` is what Peeps reads (`Collect.codecVersion`, negotiated at preflight); `writer` is
 * the newest this job writes (PQA-3201 A2: the negotiated version reaches every serializer).
 * The payload is the value's one encoding, at the lowest version that holds it; a value that
 * needs a version above either is refused, never sent.
 */
export function encodePayload(value: RecordingBlob, version: number = RECORDING_CODEC_VERSION, writer: number = RECORDING_CODEC_VERSION): Uint8Array {
  const bytes: number[] = [];
  const u8 = (n: number) => bytes.push(n);
  const varint = (n: number) => {
    if (!Number.isSafeInteger(n) || n < 0) fail(`bad integer ${n}`);
    let rest = n;
    while (rest >= 0x80) {
      bytes.push((rest % 0x80) | 0x80);
      rest = Math.floor(rest / 0x80);
    }
    bytes.push(rest);
  };
  const string = (s: string) => {
    const utf8 = Buffer.from(s, "utf8");
    if (utf8.length === 0) fail("empty string");
    if (utf8.length > MAX_STRING_BYTES) fail("string too long");
    varint(utf8.length);
    bytes.push(...utf8);
  };

  const needs = versionOf(value);
  if (needs > Math.min(version, writer, CODEC_FORMAT_VERSION)) fail(`this value needs version ${needs}; Peeps reads ${version}, this writes ${writer}`);
  if (needs === 3) checkV3(value);
  const strings =
    value.kind === "fingerprint"
      ? [
          ...value.entities.flatMap((e) => (e.file === null ? [e.id] : [e.id, e.file])),
          ...value.global,
          ...(value.closureSets ?? []).flat(),
          ...(value.routes ?? []).flatMap((r) => [r.id, ...r.outputs, ...r.consumers, ...r.navigates, ...r.stores.map((store) => store.id)]),
        ]
      : [
          ...value.universe.loadedFiles,
          ...value.universe.ambient,
          ...value.members.flatMap((m) => [...m.tokens, ...(m.bound?.state === "verified" ? m.bound.routes : []), ...(m.producers ?? []), ...(m.effects?.writes ?? []), ...(m.effects?.reads ?? [])]),
          ...(value.inventory ?? []),
          ...(value.invocations ?? []).flatMap((invocation) => invocation.excess),
          ...(value.qualification?.file ? [value.qualification.file] : []),
        ];
  const dictionary = [...new Set(strings)].sort(byBytes);
  const indexOf = new Map(dictionary.map((entry, index) => [entry, index]));
  const gaps = (indexes: readonly number[]) => {
    varint(indexes.length);
    indexes.forEach((index, i) => varint(i === 0 ? index : index - indexes[i - 1]! - 1));
  };
  const indexList = (entries: readonly string[]) => gaps([...new Set(entries)].map((e) => indexOf.get(e)!).sort((a, b) => a - b));

  bytes.push(...MAGIC);
  u8(needs);
  u8(value.kind === "fingerprint" ? 1 : 2);
  varint(dictionary.length);
  for (const entry of dictionary) string(entry);

  if (value.kind === "fingerprint") {
    const entities = ascending(value.entities, (a, b) => byBytes(a.id, b.id), "entity");
    varint(entities.length);
    for (const entity of entities) {
      if (!/^[0-9a-f]{16}$/.test(entity.valueHash)) fail("bad valueHash");
      varint(indexOf.get(entity.id)!);
      varint(entity.file === null ? 0 : indexOf.get(entity.file)! + 1);
      const layer = entity.layer === null ? NO_LAYER : LAYERS.indexOf(entity.layer);
      if (layer < 0) fail(`unknown layer ${String(entity.layer)}`);
      u8(layer);
      bytes.push(...Buffer.from(entity.valueHash, "hex"));
    }
    indexList(value.global);
    if (needs === 3) {
      // Each set in canonical order, and where each of the value's sets went.
      const sets = value.closureSets!.map((set, at) => {
        const indexes = [...new Set(set)].map((e) => indexOf.get(e)!).sort((a, b) => a - b);
        if (indexes.length === 0) fail("an empty closure set");
        return { at, indexes };
      });
      sets.sort((a, b) => byIndexes(a.indexes, b.indexes));
      const setPosition = new Map<number, number>();
      sets.forEach((set, i) => {
        if (i > 0 && byIndexes(sets[i - 1]!.indexes, set.indexes) === 0) fail("a duplicate closure set");
        setPosition.set(set.at, i);
      });
      varint(sets.length);
      for (const set of sets) gaps(set.indexes);
      const named = new Set<number>();
      const routes = ascending(value.routes!, (a, b) => byBytes(a.id, b.id), "route");
      varint(routes.length);
      for (const route of routes) {
        varint(indexOf.get(route.id)!);
        const closure = [
          ...new Set(
            route.closure.map((at) => {
              const to = setPosition.get(at);
              if (to === undefined) fail(`no closure set ${at}`);
              named.add(to);
              return to;
            }),
          ),
        ].sort((a, b) => a - b);
        gaps(closure);
        indexList(route.outputs);
        indexList(route.consumers);
        indexList(route.navigates);
        u8(bitmask(ROUTE_FLAGS, route.flags, "flags"));
        const stores = ascending(route.stores, (a, b) => byBytes(a.id, b.id), "store");
        varint(stores.length);
        stores.forEach((store, i) => {
          varint(indexOf.get(store.id)! - (i === 0 ? -1 : indexOf.get(stores[i - 1]!.id)!) - 1);
          const access = STORE_ACCESS.indexOf(store.access);
          if (access < 0) fail(`store access: unknown ${store.access}`);
          u8(access);
        });
        u8(bitmask(GUARD_FLAGS, route.guards, "guards"));
      }
      if (named.size !== sets.length) fail("a closure set no route names");
      u8(bitmask(ADMISSION_FLAGS, value.admission!, "admission"));
      u8(value.closureBudgetExceeded ? 1 : 0);
      const harness = ascending(
        value.harness!.map((each) => {
          const component = HARNESS_COMPONENTS.indexOf(each.component);
          if (component < 0) fail(`harness: unknown ${each.component}`);
          return { component, digest: each.digest };
        }),
        (a, b) => a.component - b.component,
        "harness component",
      );
      varint(harness.length);
      for (const each of harness) {
        u8(each.component);
        if (each.digest === null) u8(0);
        else {
          if (!/^[0-9a-f]{16}$/.test(each.digest)) fail("bad harness digest");
          u8(1);
          bytes.push(...Buffer.from(each.digest, "hex"));
        }
      }
      u8(value.closedWorld ? 1 : 0);
    }
    return new Uint8Array(bytes);
  }

  if (value.browser === null) u8(0);
  else {
    u8(1);
    string(value.browser.name);
    string(value.browser.version);
  }
  u8(bitmask(LAYERS, value.universe.layers, "layers"));
  u8(bitmask(EVIDENCE_KINDS, value.universe.measured, "measured"));
  indexList(value.universe.loadedFiles);
  indexList(value.universe.ambient);
  const members = ascending(value.members, (a, b) => byBytes(a.run, b.run), "run");
  varint(members.length);
  for (const member of members) {
    string(member.run);
    const attempts = ascending(member.attempts, (a, b) => a.retry - b.retry, "retry");
    varint(attempts.length);
    for (const attempt of attempts) {
      varint(attempt.retry);
      u8(attempt.passed ? 1 : 0);
    }
    u8(bitmask(EVIDENCE_KINDS, member.partial, "partial"));
    if (member.partialLayers !== undefined) {
      if ((member.partialLayers.length === 0) !== (member.partial.length === 0)) fail("partial layers without partial kinds, or the reverse");
      u8(bitmask(LAYERS, member.partialLayers, "partialLayers"));
    }
    indexList(member.tokens);
    if (needs === 3) {
      const bound = member.bound!;
      indexList(bound.state === "verified" ? bound.routes : []);
      if (bound.state === "verified") u8(0);
      else if (bound.state === "all_routes") {
        const cause = ALL_ROUTES_CAUSES.indexOf(bound.cause);
        if (cause < 0) fail(`bound: unknown cause ${bound.cause}`);
        u8(1);
        u8(cause);
      } else if (bound.state === "unqualified") {
        const cause = QUALIFICATION_CAUSES.indexOf(bound.cause);
        if (cause < 0) fail(`bound: unknown cause ${bound.cause}`);
        u8(2);
        u8(cause);
      } else fail(`bound: unknown state ${(bound as { state: string }).state}`);
      const isolation = ascending(member.isolation!, (a, b) => a.retry - b.retry || a.repeatEachIndex - b.repeatEachIndex, "isolation attempt");
      varint(isolation.length);
      for (const attempt of isolation) {
        varint(attempt.retry);
        varint(attempt.repeatEachIndex);
        u8(bitmask(ISOLATION_FLAGS, attempt.flags, "isolation"));
      }
      indexList(member.producers!);
      indexList(member.effects!.writes);
      indexList(member.effects!.reads);
      u8(member.landedOnRecorded ? 1 : 0);
    }
  }
  if (needs === 3) {
    const position = new Map(members.map((member, i) => [member.run, i]));
    const runList = (runs: readonly string[], what: string) => {
      const positions = runs.map((run) => {
        const at = position.get(run);
        if (at === undefined) fail(`${what}: run ${run} isn't a member`);
        return at;
      });
      gaps(ascending(positions, (a, b) => a - b, `${what} run`));
    };
    indexList(value.inventory!);
    runList(value.contracts!, "contracts");
    const invocations = value.invocations!.map((invocation) => {
      if (invocation.runs.length === 0) fail("an invocation with no runs");
      // A reduce, not a spread: a long run list would pass the argument limit.
      return { invocation, first: invocation.runs.reduce((low, run) => Math.min(low, position.get(run) ?? -1), Number.POSITIVE_INFINITY) };
    });
    invocations.sort((a, b) => a.first - b.first);
    varint(invocations.length);
    const seen = new Set<string>();
    for (const { invocation } of invocations) {
      for (const run of invocation.runs) {
        if (seen.has(run)) fail(`invocation: run ${run} in two invocations`);
        seen.add(run);
      }
      runList(invocation.runs, "invocation");
      indexList(invocation.excess);
      u8(invocation.servedUnexplained ? 1 : 0);
    }
    const { cause, run, file } = value.qualification!;
    if (cause === null) {
      if (run !== null || file !== null) fail("qualification: a qualified recording names a run or a file");
      u8(0);
    } else {
      const code = QUALIFICATION_CAUSES.indexOf(cause);
      if (code < 0) fail(`qualification: unknown cause ${cause}`);
      u8(code + 1);
    }
    if (run === null) varint(0);
    else {
      const at = position.get(run);
      if (at === undefined) fail(`qualification: run ${run} isn't a member`);
      varint(at + 1);
    }
    varint(file === null ? 0 : indexOf.get(file)! + 1);
  }
  return new Uint8Array(bytes);
}

/** A payload read back, refusing anything but the canonical encoding of a value, as Peeps does. */
export function decodePayload(bytes: Uint8Array): RecordingBlob {
  let at = 0;
  const u8 = () => {
    if (at >= bytes.length) fail("truncated");
    return bytes[at++]!;
  };
  const varint = () => {
    let value = 0;
    let scale = 1;
    for (;;) {
      const byte = u8();
      value += (byte & 0x7f) * scale;
      if (!Number.isSafeInteger(value)) fail("integer too large");
      if ((byte & 0x80) === 0) {
        // A trailing zero group is a second spelling of a shorter number.
        if (byte === 0 && scale > 1) fail("non-canonical integer");
        return value;
      }
      scale *= 0x80;
    }
  };
  const raw = (length: number) => {
    if (at + length > bytes.length) fail("truncated");
    at += length;
    return bytes.slice(at - length, at);
  };
  /** A list's length: every entry takes a byte at least, so one longer than the bytes left is refused before anything is read. */
  const count = () => {
    const value = varint();
    if (value > bytes.length - at) fail("count past the payload");
    return value;
  };
  // Versions 1 and 2 read strings as before, a leading BOM dropped; version 3 keeps it.
  let keepBom = false;
  const string = () => {
    const length = varint();
    if (length === 0) fail("empty string");
    if (length > MAX_STRING_BYTES) fail("string too long");
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: keepBom }).decode(raw(length));
    } catch (error) {
      if (String(error).includes("recording codec")) throw error;
      fail("bad UTF-8");
    }
  };
  const fromBitmask = <T>(vocabulary: readonly T[], mask: number, what: string): T[] => {
    if (mask >> vocabulary.length !== 0) fail(`${what}: unknown bit`);
    return vocabulary.filter((_, index) => (mask & (1 << index)) !== 0);
  };

  if (Buffer.compare(Buffer.from(raw(MAGIC.length)), Buffer.from(MAGIC)) !== 0) fail("bad magic");
  const version = u8();
  if (version < 1 || version > CODEC_FORMAT_VERSION) fail(`unknown version ${version}`);
  keepBom = version === 3;
  const kind = u8();
  if (version === 2 && kind !== 2) fail("a version 2 fingerprint");
  const dictionary: string[] = [];
  const entries = count();
  for (let i = 0; i < entries; i++) {
    const entry = string();
    if (i > 0 && byBytes(dictionary[i - 1]!, entry) >= 0) fail("dictionary out of order");
    dictionary.push(entry);
  }
  const used = new Array<boolean>(dictionary.length).fill(false);
  const entry = (index: number) => {
    if (index >= dictionary.length) fail("index past the dictionary");
    used[index] = true;
    return dictionary[index]!;
  };
  const indexList = () => {
    const entries: string[] = [];
    let index = -1;
    const length = count();
    for (let i = 0; i < length; i++) entries.push(entry((index += varint() + 1)));
    return entries;
  };

  let value: RecordingBlob;
  if (kind === 1) {
    const entities: FingerprintEntity[] = [];
    const length = count();
    let previous = -1;
    for (let i = 0; i < length; i++) {
      const id = varint();
      if (id <= previous) fail("entities out of order");
      previous = id;
      const file = varint();
      const layer = u8();
      if (layer !== NO_LAYER && layer >= LAYERS.length) fail(`unknown layer ${layer}`);
      entities.push({ id: entry(id), file: file === 0 ? null : entry(file - 1), layer: layer === NO_LAYER ? null : LAYERS[layer]!, valueHash: Buffer.from(raw(8)).toString("hex") });
    }
    const global = indexList();
    value = version === 3 ? { kind: "fingerprint", entities, global, ...readFingerprintV3(u8, varint, count, raw, entry, indexList) } : { kind: "fingerprint", entities, global };
  } else if (kind === 2) {
    const present = u8();
    if (present > 1) fail("bad browser byte");
    const browser = present === 1 ? { name: string(), version: string() } : null;
    const layers = fromBitmask(LAYERS, u8(), "layers");
    const measured = fromBitmask(EVIDENCE_KINDS, u8(), "measured");
    const loadedFiles = indexList();
    const ambient = indexList();
    const members: RecordedMember[] = [];
    const length = count();
    for (let i = 0; i < length; i++) {
      const run = string();
      if (i > 0 && byBytes(members[i - 1]!.run, run) >= 0) fail("members out of order");
      const attempts: RecordedMember["attempts"] = [];
      const tries = count();
      for (let t = 0; t < tries; t++) {
        const retry = varint();
        if (t > 0 && retry <= attempts[t - 1]!.retry) fail("retries out of order");
        const passed = u8();
        if (passed > 1) fail("bad passed byte");
        attempts.push({ retry, passed: passed === 1 });
      }
      const partial = fromBitmask(EVIDENCE_KINDS, u8(), "partial");
      if (version === 1) {
        members.push({ run, attempts, partial, tokens: indexList() });
        continue;
      }
      const partialLayers = [...fromBitmask(LAYERS, u8(), "partialLayers")];
      if ((partialLayers.length === 0) !== (partial.length === 0)) fail("partial layers without partial kinds, or the reverse");
      const tokens = indexList();
      members.push({ run, attempts, partial, partialLayers, tokens, ...(version === 3 ? readMemberV3(u8, varint, count, indexList) : {}) });
    }
    // With no member to carry partial layers, version 1 is this value's one encoding.
    if (version === 2 && members.length === 0) fail("version 2 footprints with no members");
    value = { kind: "footprints", browser, universe: { layers: [...layers], measured, loadedFiles, ambient }, members, ...(version === 3 ? readFootprintsV3(u8, varint, count, entry, indexList, members) : {}) };
  } else {
    fail(`unknown kind ${kind}`);
  }
  if (at !== bytes.length) fail("trailing bytes");
  if (used.includes(false)) fail("unreferenced dictionary entry");
  if (version === 3) checkV3(value);
  return value;
}

type ReadU8 = () => number;
type ReadVarint = () => number;

function readFingerprintV3(
  u8: ReadU8,
  varint: ReadVarint,
  count: ReadVarint,
  raw: (length: number) => Uint8Array,
  entry: (index: number) => string,
  indexList: () => string[],
): Required<Pick<Fingerprint, (typeof FINGERPRINT_V3)[number]>> {
  const fromBits = <T>(vocabulary: readonly T[], mask: number, what: string): T[] => {
    if (mask >> vocabulary.length !== 0) fail(`${what}: unknown bit`);
    return vocabulary.filter((_, index) => (mask & (1 << index)) !== 0);
  };
  const ascendingList = () => {
    const indexes: number[] = [];
    let index = -1;
    const length = count();
    for (let i = 0; i < length; i++) indexes.push((index += varint() + 1));
    return indexes;
  };
  const setIndexes: number[][] = [];
  const setCount = count();
  for (let i = 0; i < setCount; i++) {
    const indexes = ascendingList();
    if (indexes.length === 0) fail("an empty closure set");
    if (i > 0 && byIndexes(setIndexes[i - 1]!, indexes) >= 0) fail("closure sets out of order");
    setIndexes.push(indexes);
  }
  const closureSets = setIndexes.map((indexes) => indexes.map(entry));
  const named = new Set<number>();
  const routes: RecordedRoute[] = [];
  const routeCount = count();
  let previous = -1;
  for (let i = 0; i < routeCount; i++) {
    const id = varint();
    if (id <= previous) fail("routes out of order");
    previous = id;
    const closure = ascendingList();
    for (const at of closure) {
      if (at >= closureSets.length) fail(`no closure set ${at}`);
      named.add(at);
    }
    const outputs = indexList();
    const consumers = indexList();
    const navigates = indexList();
    const flags = fromBits(ROUTE_FLAGS, u8(), "flags");
    const stores: RecordedRoute["stores"] = [];
    let store = -1;
    const storeCount = count();
    for (let s = 0; s < storeCount; s++) {
      store += varint() + 1;
      const access = u8();
      if (access >= STORE_ACCESS.length) fail(`store access: unknown ${access}`);
      stores.push({ id: entry(store), access: STORE_ACCESS[access]! });
    }
    const guards = fromBits(GUARD_FLAGS, u8(), "guards");
    routes.push({ id: entry(id), closure, outputs, consumers, navigates, flags, stores, guards });
  }
  if (named.size !== closureSets.length) fail("a closure set no route names");
  const admission = fromBits(ADMISSION_FLAGS, u8(), "admission");
  const budget = u8();
  if (budget > 1) fail("bad closure budget byte");
  const harness: HarnessDigest[] = [];
  const components = count();
  let last = -1;
  for (let i = 0; i < components; i++) {
    const component = u8();
    if (component >= HARNESS_COMPONENTS.length || component <= last) fail(`harness: bad component ${component}`);
    last = component;
    const known = u8();
    if (known > 1) fail("bad harness digest byte");
    harness.push({ component: HARNESS_COMPONENTS[component]!, digest: known === 1 ? Buffer.from(raw(8)).toString("hex") : null });
  }
  const closedWorld = u8();
  if (closedWorld > 1) fail("bad closed world byte");
  return { closureSets, routes, admission, closureBudgetExceeded: budget === 1, harness, closedWorld: closedWorld === 1 };
}

function readMemberV3(u8: ReadU8, varint: ReadVarint, count: ReadVarint, indexList: () => string[]): Required<Pick<RecordedMember, (typeof MEMBER_V3)[number]>> {
  const routes = indexList();
  const state = u8();
  let bound: TestBound;
  if (state === 0) bound = { state: "verified", routes };
  else if (state === 1 || state === 2) {
    if (routes.length > 0) fail("bound: routes on a bound that isn't verified");
    const cause = u8();
    const vocabulary = state === 1 ? ALL_ROUTES_CAUSES : QUALIFICATION_CAUSES;
    if (cause >= vocabulary.length) fail(`bound: unknown cause ${cause}`);
    bound = state === 1 ? { state: "all_routes", cause: ALL_ROUTES_CAUSES[cause]! } : { state: "unqualified", cause: QUALIFICATION_CAUSES[cause]! };
  } else fail(`bound: unknown state ${state}`);
  const isolation: AttemptIsolation[] = [];
  const attempts = count();
  for (let i = 0; i < attempts; i++) {
    const retry = varint();
    const repeatEachIndex = varint();
    const previous = isolation[i - 1];
    if (previous && (retry < previous.retry || (retry === previous.retry && repeatEachIndex <= previous.repeatEachIndex))) fail("isolation attempts out of order");
    const mask = u8();
    if (mask >> ISOLATION_FLAGS.length !== 0) fail("isolation: unknown bit");
    isolation.push({ retry, repeatEachIndex, flags: ISOLATION_FLAGS.filter((_, index) => (mask & (1 << index)) !== 0) });
  }
  const producers = indexList();
  const writes = indexList();
  const reads = indexList();
  const landed = u8();
  if (landed > 1) fail("bad landed byte");
  return { bound, isolation, producers, effects: { writes, reads }, landedOnRecorded: landed === 1 };
}

function readFootprintsV3(
  u8: ReadU8,
  varint: ReadVarint,
  count: ReadVarint,
  entry: (index: number) => string,
  indexList: () => string[],
  members: readonly RecordedMember[],
): Required<Pick<Footprints, (typeof FOOTPRINTS_V3)[number]>> {
  const runAt = (position: number, what: string) => {
    if (position >= members.length) fail(`${what}: run past the members`);
    return members[position]!.run;
  };
  const runList = (what: string) => {
    const runs: number[] = [];
    let position = -1;
    const length = count();
    for (let i = 0; i < length; i++) runs.push((position += varint() + 1));
    return runs.map((each) => runAt(each, what));
  };
  const inventory = indexList();
  const contracts = runList("contracts");
  const invocations: RecordedInvocation[] = [];
  const seen = new Set<string>();
  let first = -1;
  const invocationCount = count();
  for (let i = 0; i < invocationCount; i++) {
    const runs = runList("invocation");
    if (runs.length === 0) fail("an invocation with no runs");
    for (const run of runs) {
      if (seen.has(run)) fail(`invocation: run ${run} in two invocations`);
      seen.add(run);
    }
    const at = members.findIndex((member) => member.run === runs[0]);
    if (at <= first) fail("invocations out of order");
    first = at;
    const excess = indexList();
    const served = u8();
    if (served > 1) fail("bad served byte");
    invocations.push({ runs, excess, servedUnexplained: served === 1 });
  }
  const code = u8();
  if (code > QUALIFICATION_CAUSES.length) fail(`qualification: unknown cause ${code}`);
  const run = varint();
  const file = varint();
  if (code === 0 && (run !== 0 || file !== 0)) fail("qualification: a qualified recording names a run or a file");
  return {
    inventory,
    contracts,
    invocations,
    qualification: { cause: code === 0 ? null : QUALIFICATION_CAUSES[code - 1]!, run: run === 0 ? null : runAt(run - 1, "qualification"), file: file === 0 ? null : entry(file - 1) },
  };
}
