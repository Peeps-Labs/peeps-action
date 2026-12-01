/**
 * The shapes the v3 recording carries about routes, tests and their state (PQA-3201,
 * BUILD-PLAN §2.1, §2.3), shared by the build side (route closures, A2; test bounds and
 * attribution, A4–A7) and the state side (store reach, guards, isolation, A9–A11). Types
 * only: the codec owns their wire numbering (u8 codes and bits, from the S1 golden), so a
 * renumbering there changes nothing here.
 *
 * Every id is a plaintext entity id as the fingerprint names it (`route:/c/[id]`,
 * `file:app/c/page.tsx`, `fn:server:…`, `out:server/app/c.html`); `hash.ts` keys them before
 * anything leaves the job.
 */

/** Why evidence can't bound what a change reaches or a test observes (BUILD-PLAN §3.1). */
export type QualificationCause =
  | "harness_unbound"
  | "route_unexplained"
  | "request_log_lost"
  | "transport_uncounted"
  | "served_unexplained"
  | "build_changed"
  | "build_unreadable"
  | "trace_config"
  | "route_unplaced"
  | "opaque_dispatch"
  | "output_unowned"
  | "change_routing"
  | "closure_over_budget"
  | "effects_unbounded"
  | "exact_base_incomplete"
  | "isolation_unproven";

/** A route's flags (fingerprint v3 `routes[].flags`). */
export interface RouteFlags {
  /** Its closure requests an address the scanner can't read: it could reach any route. */
  opaqueDispatch: boolean;
  /** Next prerenders it: its output is built, not served fresh. */
  prerendered: boolean;
  /** A route Peeps can't place, such as an intercepting route. */
  unplaced: boolean;
}

/** How a route's closure touches one store (fingerprint v3 `routes[].storeAccess`). */
export type StoreAccess = "reader_only" | "writer" | "handle" | "registers_on_first_use";

/** The three state guards over a route's reachable effect paths (fingerprint v3 `routes[].guards`, A10). */
export interface GuardFlags {
  /** Module-level mutable state: a top-level `let`/`var`, a `new Map/Set`, an empty literal, a mutated top-level literal. */
  sharedState: boolean;
  /** A store acquired after an `await`, directly or through a sync helper. */
  lateStoreTake: boolean;
  /** Un-awaited scheduling. */
  backgroundWork: boolean;
}

/** What the whole build admits, before any route (fingerprint v3 `admission`). */
export interface AdmissionFlags {
  middleware: boolean;
  proxy: boolean;
  /** `outputFileTracingIncludes`/`Excludes`: the trace lists aren't the closures. */
  tracingConfig: boolean;
  manifestsUnreadable: boolean;
  /** `basePath`, rewrites, i18n: a request's path isn't its route's. */
  routingConfig: boolean;
  /** The app took requests the request log can't count (A1): set from the recording, never from the build. */
  transportUncounted: boolean;
}

/** One route's build closure and what it owns (fingerprint v3 `routes[]`, the build side: A2). */
export interface RouteClosure {
  /** `route:<pattern>`; for a route Peeps can't place (`flags.unplaced`), its built entry's `out:` id, as the fingerprint keys it. */
  route: string;
  /** The `file:`/`fn:` ids in its build closure: entry chunk sources, its `.nft.json` server chunks' sources, traced workspace sources. */
  closure: string[];
  /** The `out:` ids it owns. */
  outputs: string[];
  /** The `route:` ids whose closure calls this route: own-host server `fetch`, client→route calls, server actions, cache and prerender consumers. */
  consumers: string[];
  flags: RouteFlags;
}

/**
 * One route's state (fingerprint v3 `routes[].stores`, `storeAccess`, `guards`, the state
 * side: A9, A10). Apart from its closure so neither side fills the other's fields with a
 * default that reads as evidence.
 */
export interface RouteState {
  /** `route:<pattern>`. */
  route: string;
  /** Store ids its closure touches, each with how. */
  stores: Array<{ store: string; access: StoreAccess }>;
  guards: GuardFlags;
}

/** Every route's closure, and what the build admits (fingerprint v3 `routes`, `admission`, `closureBudgetExceeded`). */
export interface RouteClosures {
  routes: RouteClosure[];
  admission: AdmissionFlags;
  closureBudgetExceeded: boolean;
}

/** What a test can observe (footprints v3 member `bound` and `boundState`). */
export type TestBound =
  | { state: "verified"; routes: string[] }
  | { state: "all_routes"; cause: QualificationCause }
  | { state: "unqualified"; cause: QualificationCause };

/** One attempt's isolation evidence (footprints v3 member `isolation`, A11), keyed by `(retry, repeatEachIndex)`. */
export interface AttemptIsolation {
  retry: number;
  repeatEachIndex: number;
  /** The first own-host request in the attempt's window is the reset POST, answered 200. */
  resetFirst: boolean;
  /** Its contexts were closed before the next reset. */
  teardownVerified: boolean;
  /** No request from its window was in flight when the next reset started, or its late work is confined to the dropped store. */
  drained: boolean;
  /** No overlap with another attempt. */
  nonOverlapping: boolean;
}

/** The seven harness components a fingerprint binds (fingerprint v3 `harness`), in wire order. */
export type HarnessComponent = "app_start" | "environment" | "fixtures" | "playwright_project" | "matrix_leg" | "workers" | "retries";

/**
 * Each component's 8-byte digest in hex, an HMAC under the project key. A component the
 * `--list --reporter=json` config doesn't carry is absent, and left out of the comparison on
 * both sides; `unknown` is only for an input present but unreadable.
 */
export type HarnessBinding = Partial<Record<HarnessComponent, string | "unknown">>;

/** The stores a test, with its fixtures, hooks and teardown, can write and read (footprints v3 member `effects`, A9). */
export interface TestEffects {
  writes: string[];
  reads: string[];
}
