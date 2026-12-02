/** The v3 enrichment as it crosses the scanner's process boundary (PQA-3201 A2). No parser: the action's own bundle imports this. */
import type { RouteState } from "./server/bound-types";
import type { HarnessSources } from "./harness-sources";
import type { RouteBuild, RouteClosures } from "./server/bound-types";
import { closureSetsOf } from "./server/closure-sets";

/** Route closures as they cross a process boundary: each distinct set once. */
export interface FactoredClosures extends Omit<RouteClosures, "routes"> {
  sets: string[][];
  routes: Array<Omit<RouteBuild, "closure"> & { closure: number[] }>;
}

export interface Enrichment {
  closures: FactoredClosures;
  /** `file:` sources the closures name that no fingerprint entity holds, each with its content's hash. */
  traceOnly: Array<[string, string]>;
  /** Names server-side closure sources reference statically, sorted. */
  envNames: string[];
  /** Closure sources that read the environment as a whole or by a computed name: logged; they name nothing (BUILD-PLAN §10). */
  wholeEnv: string[];
  harness?: HarnessSources;
  ms: number;
  /** Each route's stores and guards (A9, A10), read in the same process; null when route mode is refused, so none is read. */
  states?: Array<{ route: string } & RouteState> | null;
  statesMs?: number;
}

export function factor(closures: RouteClosures): FactoredClosures {
  const { sets, byRoute } = closureSetsOf(closures.routes.map((r) => r.closure));
  return { ...closures, sets, routes: closures.routes.map((r, i) => ({ ...r, closure: byRoute[i]! })) };
}

export function unfactor(factored: FactoredClosures): RouteClosures {
  const { sets, routes, ...rest } = factored;
  return { ...rest, routes: routes.map((r) => ({ ...r, closure: r.closure.flatMap((at) => sets[at] ?? []) })) };
}

/** References across every route: what a factored fingerprint stores beside its sets. */
export const referencesOf = (factored: FactoredClosures) => factored.routes.reduce((n, r) => n + r.closure.length, 0);

