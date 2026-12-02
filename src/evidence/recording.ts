/**
 * A fingerprint and a job's footprints as the codec's values, every id keyed under the
 * project key (`hash.ts`): what leaves the job holds no source path, function name or
 * route. Pure.
 */
import { LAYERS, type FingerprintEntity, type Layer, type RecordedMember, type RecordingBlob } from "./codec";
import type { RecordedRoute } from "./codec";
import { closureSetsOf } from "./server/closure-sets";
export { closureSetsOf } from "./server/closure-sets";
import type { AttemptIsolation, HarnessDigest, InventoryIdentity, QualificationCause, RouteClosures, RouteState, TestBound, TestEffects } from "./server/bound-types";
import type { Fingerprint } from "./fingerprint/rules";
import { evidenceTokens, identityToken, keyedId, tokenOf } from "./hash";
import { unionEvidence, type AttemptEvidence, type EvidenceKind } from "./port";

const VALUE_HEX = 16;

function layerOf(plain: string): Layer {
  if (plain.startsWith("fn:browser:") || plain.startsWith("css:")) return "browser";
  if (plain.startsWith("out:")) return "build";
  return "server";
}

/** What a version 3 fingerprint adds (PQA-3201 A2), all plaintext until keyed here. */
export interface FingerprintV3Input {
  closures: RouteClosures;
  /** Each route's stores and guards (A9, A10), by route id. A route without one leaves the fingerprint at version 1. */
  states: ReadonlyMap<string, RouteState>;
  harness: HarnessDigest[];
  /** Plaintext `file:` ids the closures name that no legacy entity holds, each with its value hash: v3 entities only (review sol P2-7). */
  extraEntities?: Array<[string, string]>;
  /** Next itself serves the app (`closedWorld`): proven, else false. */
  closedWorld: boolean;
}

/** The version 3 sections, every id keyed; null when a route has no state, so nothing reads a missing state as none. */
function fingerprintV3(fingerprint: Fingerprint, key: Buffer, input: FingerprintV3Input): Pick<Extract<RecordingBlob, { kind: "fingerprint" }>, "closureSets" | "routes" | "admission" | "closureBudgetExceeded" | "harness" | "closedWorld"> | null {
  const states = input.closures.routes.map((route) => input.states.get(route.id));
  if (states.some((state) => state === undefined)) return null;
  // With no admission refusal, Peeps reads every `route:` entity as one with a record. A
  // build over its closure budget has none: it stays at version 1, as does any entity the
  // closures miss, rather than be refused at upload.
  const records = new Set(input.closures.routes.map((route) => route.id));
  if (input.closures.admission.length === 0 && [...fingerprint.entities.keys()].some((id) => id.startsWith("route:") && !records.has(id))) return null;
  const keyed = (ids: readonly string[]) => ids.map((id) => tokenOf(key, id));
  // A closure entry is one the fingerprint names (an entity or an entity's file), as Peeps
  // checks. A traced source no entity holds is left out: a change to it is in no closure, so
  // it runs everything, as an unaccounted change does. An output is an `out:` entity.
  const extra = new Map(input.extraEntities ?? []);
  const named = new Set([...fingerprint.entities.keys(), ...[...fingerprint.files.values()].map((f) => `file:${f}`), ...extra.keys()]);
  const { sets, byRoute } = closureSetsOf(input.closures.routes.map((route) => keyed(route.closure.filter((id) => named.has(id)))));
  const routes: RecordedRoute[] = input.closures.routes.map((route, i) => ({
    id: tokenOf(key, route.id),
    closure: byRoute[i]!,
    outputs: keyed(route.outputs.filter((id) => fingerprint.entities.has(id))),
    // A consumer is another route record (Peeps' check).
    consumers: keyed(route.consumers.filter((id) => records.has(id))),
    // A navigation's target is another route record too.
    navigates: keyed(route.navigates.filter((id) => records.has(id))),
    flags: [...route.flags],
    stores: states[i]!.stores.map((store) => ({ id: tokenOf(key, store.id), access: store.access })),
    guards: [...states[i]!.guards],
  }));
  return { closureSets: sets, routes, admission: [...input.closures.admission], closureBudgetExceeded: input.closures.closureBudgetExceeded, harness: input.harness.map((h) => ({ ...h })),
    // Middleware or a proxy runs before every route: never a closed world, whatever the caller says.
    closedWorld: input.closedWorld && !input.closures.admission.includes("middleware") && !input.closures.admission.includes("proxy"),
  };
}

export function fingerprintRecording(fingerprint: Fingerprint, key: Buffer, v3?: FingerprintV3Input): RecordingBlob {
  const entities: FingerprintEntity[] = [];
  for (const [plain, values] of fingerprint.entities) {
    const source = fingerprint.files.get(plain);
    entities.push({
      id: tokenOf(key, plain),
      file: source === undefined ? null : tokenOf(key, `file:${source}`),
      layer: layerOf(plain),
      valueHash: keyedId(key, "value", values).slice(0, VALUE_HEX),
    });
  }
  // Only what the upload names: a global id that is no entity can't be read.
  const global = fingerprint.global.filter((plain) => fingerprint.entities.has(plain)).map((plain) => tokenOf(key, plain));
  const sections = v3 ? fingerprintV3(fingerprint, key, v3) : null;
  // A trace-only workspace source is a v3 entity of its own, so its closures can name it; a legacy payload never has it.
  if (sections && v3?.extraEntities) {
    for (const [plain, hash] of v3.extraEntities) if (!fingerprint.entities.has(plain)) entities.push({ id: tokenOf(key, plain), file: null, layer: "server", valueHash: keyedId(key, "value", hash).slice(0, VALUE_HEX) });
  }
  return { kind: "fingerprint", entities, global, ...(sections ?? {}) };
}

export interface MemberEvidence {
  run: string;
  attempts: Array<{ retry: number; passed: boolean }>;
  /** Every collector's answer for every attempt of the test. */
  evidence: AttemptEvidence[];
}

export interface FootprintsInput {
  layers: Layer[];
  measured: EvidenceKind[];
  members: MemberEvidence[];
  /** Plaintext `file:` keys of what a measured process loaded, run or not. */
  loadedFiles?: string[];
  /** Plaintext keys every test shares: the app's code with no test running (`fn:`, `file:`), and the job's `table:r:` / `table:w:` keys. */
  ambient?: string[];
  /** The browser build that recorded: recording metadata, never the binding. */
  browser?: { name: string; version: string } | null;
  /** The codec version Peeps reads (`Collect.codecVersion`): 2 and newer say each member's partial layers. */
  codecVersion?: number;
  /** PQA-3201 v3: every part, for every member, or none is written (plaintext; keyed here). */
  v3?: FootprintsV3Input;
}

/** What footprints version 3 adds, plaintext: each member's by its run, then the recording's. */
export interface FootprintsV3Input {
  /** A5/A6: what each test can observe. */
  bounds: ReadonlyMap<string, TestBound>;
  /** A11: per attempt; a run with none has no isolation evidence. */
  isolation: ReadonlyMap<string, AttemptIsolation[]>;
  /** A6: the producer `file:` ids whose output each test follows. */
  producers: ReadonlyMap<string, string[]>;
  /** A9: the store ids each test can write and read. */
  effects: ReadonlyMap<string, TestEffects>;
  /** A4: every own-host request of every attempt landed on a recorded route (all_routes precision, i). */
  landed: ReadonlyMap<string, boolean>;
  /** A7: the exact-base inventory. */
  inventory?: InventoryIdentity[];
  /** A11: the isolation-contract runs. */
  contracts?: string[];
  /** A4: each invocation's runs, its excess routes (plaintext matchers) and whether it served the unexplained. */
  invocations?: Array<{ runs: string[]; excess: string[]; servedUnexplained: boolean }>;
  qualification?: { cause: QualificationCause | null; run: string | null; file: string | null };
}

/** The v3 sections, keyed; null when any part is missing, so a missing part is never read as none. */
function footprintsV3(key: Buffer, members: RecordedMember[], input: FootprintsV3Input): { members: RecordedMember[]; extra: Pick<Extract<RecordingBlob, { kind: "footprints" }>, "inventory" | "contracts" | "invocations" | "qualification"> } | null {
  const { inventory, contracts, invocations, qualification } = input;
  if (!inventory || !contracts || !invocations || !qualification) return null;
  const route = (r: string) => tokenOf(key, `route:${r}`);
  const out: RecordedMember[] = [];
  for (const member of members) {
    const bound = input.bounds.get(member.run);
    const producers = input.producers.get(member.run);
    const effects = input.effects.get(member.run);
    // Every part per member, isolation included: a run with none is evidence missing, never "none" (A12).
    const isolation = input.isolation.get(member.run);
    if (!bound || !producers || !effects || !isolation || member.partialLayers === undefined) return null;
    out.push({
      ...member,
      bound: bound.state === "verified" ? { state: "verified", routes: bound.routes.map(route) } : bound,
      isolation: isolation.map((a) => ({ ...a, flags: [...a.flags] })),
      producers: producers.map((f) => tokenOf(key, f)),
      effects: { writes: effects.writes.map((s) => tokenOf(key, s)), reads: effects.reads.map((s) => tokenOf(key, s)) },
      landedOnRecorded: input.landed.get(member.run) === true,
    });
  }
  return {
    members: out,
    extra: {
      inventory: inventory.map((identity) => identityToken(key, identity)),
      contracts: [...contracts],
      invocations: invocations.map((i) => ({ runs: [...i.runs], excess: i.excess.map(route), servedUnexplained: i.servedUnexplained })),
      qualification: { cause: qualification.cause, run: qualification.run, file: qualification.file === null ? null : tokenOf(key, qualification.file) },
    },
  };
}

export function footprintsRecording(key: Buffer, input: FootprintsInput): RecordingBlob {
  const members: RecordedMember[] = input.members.map(({ run, attempts, evidence }) => {
    // No evidence from any collector proves nothing: every measured kind is unknown.
    const layered = (input.codecVersion ?? 1) >= 2;
    if (evidence.length === 0) return { run, attempts, partial: [...input.measured], ...(layered && input.measured.length > 0 ? { partialLayers: [...LAYERS] } : layered ? { partialLayers: [] } : {}), tokens: [] };
    const union = unionEvidence(evidence);
    return { run, attempts, partial: union.partial, ...(layered ? { partialLayers: union.layers ?? [] } : {}), tokens: evidenceTokens(key, union) };
  });
  const universe = { layers: input.layers, measured: input.measured, loadedFiles: (input.loadedFiles ?? []).map((f) => tokenOf(key, f)), ambient: (input.ambient ?? []).map((k) => tokenOf(key, k)) };
  const v3 = input.v3 ? footprintsV3(key, members, input.v3) : null;
  if (v3) return { kind: "footprints", browser: input.browser ?? null, universe, members: v3.members, ...v3.extra };
  return { kind: "footprints", browser: input.browser ?? null, universe, members };
}
