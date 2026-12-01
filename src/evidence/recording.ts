/**
 * A fingerprint and a job's footprints as the codec's values, every id keyed under the
 * project key (`hash.ts`): what leaves the job holds no source path, function name or
 * route. Pure.
 */
import { LAYERS, type FingerprintEntity, type Layer, type RecordedMember, type RecordingBlob } from "./codec";
import type { RecordedRoute } from "./codec";
import type { HarnessDigest, RouteClosures, RouteState } from "./server/bound-types";
import type { Fingerprint } from "./fingerprint/rules";
import { evidenceTokens, keyedId, tokenOf } from "./hash";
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
}

/**
 * Closures factored into sets: the ids every route holds alike form one set, so a shared chunk
 * group is stored once, not once per route. Each id's set is the routes that hold it.
 */
export function closureSetsOf(closures: ReadonlyArray<readonly string[]>): { sets: string[][]; byRoute: number[][] } {
  const holders = new Map<string, number[]>();
  closures.forEach((closure, route) => {
    for (const id of new Set(closure)) {
      let list = holders.get(id);
      if (!list) holders.set(id, (list = []));
      list.push(route);
    }
  });
  const groups = new Map<string, { ids: string[]; routes: number[] }>();
  for (const [id, routes] of holders) {
    const group = routes.join(",");
    let entry = groups.get(group);
    if (!entry) groups.set(group, (entry = { ids: [], routes }));
    entry.ids.push(id);
  }
  const sets: string[][] = [];
  const byRoute: number[][] = closures.map(() => []);
  for (const { ids, routes } of groups.values()) {
    const at = sets.push(ids.sort()) - 1;
    for (const route of routes) byRoute[route]!.push(at);
  }
  return { sets, byRoute };
}

/** The version 3 sections, every id keyed; null when a route has no state, so nothing reads a missing state as none. */
function fingerprintV3(key: Buffer, input: FingerprintV3Input): Pick<Extract<RecordingBlob, { kind: "fingerprint" }>, "closureSets" | "routes" | "admission" | "closureBudgetExceeded" | "harness"> | null {
  const states = input.closures.routes.map((route) => input.states.get(route.id));
  if (states.some((state) => state === undefined)) return null;
  const keyed = (ids: readonly string[]) => ids.map((id) => tokenOf(key, id));
  const { sets, byRoute } = closureSetsOf(input.closures.routes.map((route) => keyed(route.closure)));
  const routes: RecordedRoute[] = input.closures.routes.map((route, i) => ({
    id: tokenOf(key, route.id),
    closure: byRoute[i]!,
    outputs: keyed(route.outputs),
    consumers: keyed(route.consumers),
    flags: [...route.flags],
    stores: states[i]!.stores.map((store) => ({ id: tokenOf(key, store.id), access: store.access })),
    guards: [...states[i]!.guards],
  }));
  return { closureSets: sets, routes, admission: [...input.closures.admission], closureBudgetExceeded: input.closures.closureBudgetExceeded, harness: input.harness.map((h) => ({ ...h })) };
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
  const sections = v3 ? fingerprintV3(key, v3) : null;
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
}

export function footprintsRecording(key: Buffer, input: FootprintsInput): RecordingBlob {
  const members: RecordedMember[] = input.members.map(({ run, attempts, evidence }) => {
    // No evidence from any collector proves nothing: every measured kind is unknown.
    const layered = (input.codecVersion ?? 1) >= 2;
    if (evidence.length === 0) return { run, attempts, partial: [...input.measured], ...(layered && input.measured.length > 0 ? { partialLayers: [...LAYERS] } : layered ? { partialLayers: [] } : {}), tokens: [] };
    const union = unionEvidence(evidence);
    return { run, attempts, partial: union.partial, ...(layered ? { partialLayers: union.layers ?? [] } : {}), tokens: evidenceTokens(key, union) };
  });
  return { kind: "footprints", browser: input.browser ?? null, universe: { layers: input.layers, measured: input.measured, loadedFiles: (input.loadedFiles ?? []).map((f) => tokenOf(key, f)), ambient: (input.ambient ?? []).map((k) => tokenOf(key, k)) }, members };
}
