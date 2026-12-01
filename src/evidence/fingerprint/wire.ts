/** A fingerprint as JSON, as the scanner's process answers it (`reach/main.ts`). No parser here: the action's own bundle imports this. */
import type { Fingerprint, ScriptIndex } from "./rules";
import type { HarnessSources } from "../harness-sources";
import type { RouteEvidence } from "./read-build";

export interface WireFingerprint {
  entities: Array<[string, string]>;
  files: Array<[string, string]>;
  global: string[];
  scripts: Array<[string, ScriptIndex]>;
  sheets: Array<[string, ScriptIndex]>;
  /** PQA-3201 A2: the route evidence, when the scanner was given the repository's root. */
  routes?: RouteEvidence;
  /** PQA-3201 A2: the harness's sources, when the scanner was given the suite. */
  harness?: HarnessSources;
}

export function toWire(fingerprint: Fingerprint): WireFingerprint {
  return {
    entities: [...fingerprint.entities],
    files: [...fingerprint.files],
    global: fingerprint.global,
    scripts: [...fingerprint.scripts],
    sheets: [...fingerprint.sheets],
  };
}

export function fromWire(wire: WireFingerprint): Fingerprint {
  return {
    entities: new Map(wire.entities),
    files: new Map(wire.files),
    global: wire.global,
    scripts: new Map(wire.scripts),
    sheets: new Map(wire.sheets),
  };
}
