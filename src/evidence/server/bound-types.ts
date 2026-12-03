/**
 * The codec version 3 vocabularies and shapes (PQA-3201 verified selection, BUILD-PLAN §2.1,
 * §2.3), shared by the build side (route closures, A2; test bounds and attribution, A4–A7),
 * the state side (store reach, guards, isolation, A9–A11) and the codec. Each vocabulary is
 * Peeps' list in `src/lib/repo-backed/impact-evidence.ts`, copied as it is there: a bit or a
 * code on the wire is a position in its list, so the lists only ever grow at the end, on both
 * sides together.
 *
 * Every id is a plaintext entity id as the fingerprint names it (`route:/c/:id`,
 * `file:app/c/page.tsx`, `fn:server:…`, `out:server/app/c.html`) until `hash.ts` keys it,
 * before anything leaves the job.
 */

/** A route's `flags` u8. */
export const ROUTE_FLAGS = ["opaque_dispatch", "prerendered", "unplaced"] as const;
export type RouteFlag = (typeof ROUTE_FLAGS)[number];

/** How a route's closure uses a store: its `storeAccess` u8. */
export const STORE_ACCESS = ["reader", "writer", "handle", "registers"] as const;
export type StoreAccess = (typeof STORE_ACCESS)[number];

/**
 * The plaintext store ids with a fixed meaning (BUILD-PLAN §10). The action keys each with the
 * project key as it keys any id; Peeps keys the same literal to recognise it. `store:*` is
 * every store and `store:process:*` every process store; a total reset is `store:process:*`
 * with access `writer`.
 */
export const FIXED_STORE_IDS = ["store:*", "store:process:*", "store:cache", "store:db", "store:fs", "store:tasks", "store:external"] as const;
export type FixedStoreId = (typeof FIXED_STORE_IDS)[number];

/** A route's `guards` u8. */
export const GUARD_FLAGS = ["shared_state", "late_store_take", "background_work"] as const;
export type GuardFlag = (typeof GUARD_FLAGS)[number];

/** The fingerprint's `admission` u8: what keeps a project out of verified selection. */
export const ADMISSION_FLAGS = ["middleware", "proxy", "tracing_config", "manifests_unreadable", "routing_config", "transport_uncounted", "route_unplaced", "closure_over_budget"] as const;
export type AdmissionFlag = (typeof ADMISSION_FLAGS)[number];

/** The harness binding's components, in BUILD-PLAN §2.1's order. */
export const HARNESS_COMPONENTS = ["app_start", "environment", "fixtures", "project", "matrix", "workers", "retries"] as const;
export type HarnessComponent = (typeof HARNESS_COMPONENTS)[number];

/**
 * Why a recording, a test or a change can't be verified (BUILD-PLAN §3.1). A recording's
 * `qualification` stores a code as its position plus one (0 is qualified); a member's
 * unqualified bound stores its position.
 */
export const QUALIFICATION_CAUSES = [
  "harness_unbound",
  "route_unexplained",
  "request_log_lost",
  "transport_uncounted",
  "served_unexplained",
  "build_changed",
  "build_unreadable",
  "trace_config",
  "route_unplaced",
  "opaque_dispatch",
  "output_unowned",
  "change_routing",
  "closure_over_budget",
  "effects_unbounded",
  "exact_base_incomplete",
  "isolation_unproven",
] as const;
export type QualificationCause = (typeof QUALIFICATION_CAUSES)[number];

/** Why a test's bound is every route (BUILD-PLAN §3.4): its destination comes from a response, a script, or an address Peeps can't read. */
export const ALL_ROUTES_CAUSES = ["response", "script", "address"] as const;
export type AllRoutesCause = (typeof ALL_ROUTES_CAUSES)[number];

/** One attempt's isolation evidence: its u8. */
export const ISOLATION_FLAGS = [
  /** The reset answered 200 as the attempt's first own-host request. */
  "reset_first",
  "teardown_verified",
  /** Outstanding work drained or confined. */
  "work_drained",
  "non_overlapping",
] as const;
export type IsolationFlag = (typeof ISOLATION_FLAGS)[number];

/** A route's closure as the build gives it (A2): `route-closure.ts`. */
export interface RouteBuild {
  /** The `route:` entity id. */
  id: string;
  /** The `file:`/`fn:` ids in its build closure: entry chunk sources, its `.nft.json` server chunks' sources, traced workspace sources. */
  closure: string[];
  /** The `out:` ids it owns. */
  outputs: string[];
  /** The `route:` ids whose closure calls this route: own-host server `fetch`, client→route calls, server actions. */
  consumers: string[];
  /**
   * The `route:` ids its own code navigates to (a link, a form, the router, a redirect): followed
   * only from this route to them, never from them back (orchestrator ruling 1, codec v3).
   */
  navigates: string[];
  flags: RouteFlag[];
}

/** A route's state (A9, A10): the stores its closure touches and its guards. */
export interface RouteState {
  /** Strictly ascending by id. */
  stores: Array<{ id: string; access: StoreAccess }>;
  guards: GuardFlag[];
}

/** One `route:` entity's record in fingerprint v3: its build closure and its state. */
export type RouteClosure = RouteBuild & RouteState;

/** Every route's closure from the build, and what the build admits (A2). */
export interface RouteClosures {
  routes: RouteBuild[];
  /** From the build; `transport_uncounted` comes from the recording's request log (A1), never from here. */
  admission: AdmissionFlag[];
  closureBudgetExceeded: boolean;
  /**
   * Built entries of routes Peeps can't place, such as an intercepting route: never a
   * `routes[]` record. Any here gives the recording the `route_unplaced` qualification cause.
   */
  unplaced: string[];
}

/**
 * One harness component's keyed digest. A component the inventory doesn't carry is left
 * out (omitted from the comparison); `digest` is null only for an input that is present but
 * unreadable.
 */
export interface HarnessDigest {
  component: HarnessComponent;
  /** 16 lowercase hex characters, or null for unreadable. */
  digest: string | null;
}

/** What a test can observe. Only a verified bound names routes. */
export type TestBound =
  | { state: "verified"; routes: string[] }
  | { state: "all_routes"; cause: AllRoutesCause }
  | { state: "unqualified"; cause: QualificationCause };

export interface AttemptIsolation {
  retry: number;
  repeatEachIndex: number;
  flags: IsolationFlag[];
}

/** The stores a test, with its fixtures, hooks and teardown, can write and read. */
export interface TestEffects {
  writes: string[];
  reads: string[];
}

/** A test identity in a recording's unfiltered discovery; stored keyed, as `identityToken` (hash.ts) gives it. */
export interface InventoryIdentity {
  path: string;
  titlePath: string[];
  /** The Playwright project's name; the empty string for the unnamed one. */
  project: string;
  repeat: number;
}

/** One Playwright invocation of a recording job, and what it served unexplained. */
export interface RecordedInvocation {
  /** Its member runs, never empty; a run is in one invocation at most. */
  runs: string[];
  /** Route tokens the app served that no member's request explains. */
  excess: string[];
  servedUnexplained: boolean;
}

/** Whether a recording qualifies for verified selection, and if not, where. */
export interface RecordingQualification {
  /** Null when it qualifies. */
  cause: QualificationCause | null;
  /** The member run the cause is about, when one is. */
  run: string | null;
  /** The `file:` id the cause is about, when one is. */
  file: string | null;
}
