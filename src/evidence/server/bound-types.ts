/**
 * The shapes codec v3 carries for verified test selection (PQA-3201 BUILD-PLAN §2.1, §2.3).
 * Types only. A stub: A2 (route closures) owns this file and replaces it; A9–A11 build on it.
 */

/** bit0 opaque_dispatch, bit1 prerendered, bit2 unplaced. */
export type RouteFlags = number;

/** How a route reaches one store: 0 reader only, 1 writer, 2 handle, 3 registers on first use. */
export type StoreAccess = 0 | 1 | 2 | 3;

/** bit0 shared_state, bit1 late_store_take, bit2 background_work. */
export type GuardFlags = number;

export interface RouteClosure {
  route: string;
  /** `file:`/`fn:` entity ids in its build closure. */
  closure: string[];
  /** `out:` ids it owns. */
  outputs: string[];
  /** `route:` ids whose closure calls this route. */
  consumers: string[];
  flags: RouteFlags;
  stores: Array<{ store: string; access: StoreAccess }>;
  guards: GuardFlags;
}

export interface RouteClosures {
  routes: RouteClosure[];
  /** bit0 middleware, bit1 proxy, bit2 tracing includes/excludes, bit3 manifests unreadable, bit4 routing config, bit5 transport uncounted. */
  admission: number;
  closureBudgetExceeded: boolean;
}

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

export type AllRoutesCause = "response" | "script" | "address";

export type TestBound =
  | { state: "verified"; routes: string[] }
  | { state: "all_routes"; cause: AllRoutesCause }
  | { state: "unqualified"; cause: QualificationCause };

/** One attempt's bits: bit0 reset first, bit1 teardown verified, bit2 work drained or confined, bit3 non-overlapping. */
export interface AttemptIsolation {
  retry: number;
  repeatEachIndex: number;
  bits: number;
}

/** Seven `(component, digest)` pairs; a component the JSON can't resolve is left out. */
export interface HarnessBinding {
  components: Array<{ component: number; digest: string }>;
}

/** Store ids a test (with its fixtures, hooks and teardown) can write, and those it reads. */
export interface TestEffects {
  writes: string[];
  reads: string[];
}
