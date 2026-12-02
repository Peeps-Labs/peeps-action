/**
 * The three state guards over each route's reachable effect paths (PQA-3201 A10; FINAL §3.3
 * point 4), on whichever tree it is given: the caller runs it on both. Every route, every
 * reachable call, changed or not: an unchanged helper reached by a changed caller counts.
 *
 * - shared_state: reachable code touches module-level state (`guard-rules.ts`).
 * - late_store_take: a store taken after an `await`, directly or through a synchronous
 *   helper called after it, or inside a callback that may run later. Takes are tracked in
 *   execution order across calls (`store-reach.ts`, `GuardFacts`).
 * - background_work: scheduling nobody awaits: a timer outside an awaited promise, an
 *   interval, `after`, `waitUntil`, a detached async call or `.then` chain.
 *
 * A route whose entry can't be read trips all three. Pure.
 */
import { GUARD_FLAGS, type GuardFlag, type RouteClosures, type RouteState } from "./bound-types";
import { ALL_STORES, reachRoute, routeEntries, StoreProgram, type SourceTree, type StoreReachRoute } from "./store-reach";

export function stateGuards(routes: readonly StoreReachRoute[], tree: SourceTree, options: { maxWalks?: number } = {}): Array<{ route: string; guards: GuardFlag[] }> {
  return routeStates(routes, tree, options).map(({ route, guards }) => ({ route, guards }));
}

/**
 * Why a route is every store, and why each guard it trips tripped: `file:line code (reason)`,
 * the first place found (Fable 11). For the logs; never uploaded.
 */
export type RouteWhy = Partial<Record<GuardFlag | "store:*", string>>;

/**
 * One route's state as the action uses it: what is uploaded (`stores`, `guards`) and, for the
 * action alone, its why trace and whether it may register a key after an await (A11's drained
 * bit reads it).
 */
export type ActionRouteState = { route: string } & RouteState & { why?: RouteWhy; lateRegistration?: true; totalReset?: true; /** Why a reset it calls isn't total (S4b review): action-only, for the logs. */ notTotal?: string };

/** A route walk Peeps couldn't finish (a stack too deep, a deadline): every store, every guard. */
export function worstRouteState(route: string, reason: string): ActionRouteState {
  return { route, stores: [{ id: ALL_STORES, access: "writer" }], guards: [...GUARD_FLAGS], lateRegistration: true, why: { "store:*": reason, shared_state: reason, late_store_take: reason, background_work: reason } };
}

/** One route's state from one walk, with its why trace; a walk that throws is the worst state. */
export function routeStateOf(program: StoreProgram, route: StoreReachRoute): ActionRouteState {
  let reached: ReturnType<typeof reachRoute>;
  try {
    reached = reachRoute(program, route);
  } catch (error) {
    return worstRouteState(route.route, `the walk failed: ${String(error).slice(0, 120)}`);
  }
  const tripped: Record<GuardFlag, boolean> = reached.unreadable
    ? { shared_state: true, late_store_take: true, background_work: true }
    : { shared_state: reached.guards.shared, late_store_take: reached.guards.late, background_work: reached.guards.background };
  const guards = GUARD_FLAGS.filter((flag) => tripped[flag]);
  const { why: facts } = reached.guards;
  const of: Record<GuardFlag, string | undefined> = { shared_state: facts.shared, late_store_take: facts.late, background_work: facts.background };
  const why: RouteWhy = {};
  if (reached.unreadable) why["store:*"] = facts.store ?? "every store";
  for (const flag of guards) why[flag] = of[flag] ?? facts.store ?? "unknown";
  // Not uploaded: a key it may register after an await, which A11's drained bit can't excuse.
  const lateRegistration = reached.guards.lateRegister || reached.unreadable;
  // Not uploaded: whether it drops every registry slot; a route Peeps couldn't read proves no reset.
  const totalReset = reached.guards.totalReset && !reached.unreadable;
  const notTotal = totalReset ? undefined : reached.unreadable && facts.reset === undefined ? undefined : facts.reset;
  return { route: route.route, stores: reached.stores, guards, ...(Object.keys(why).length > 0 ? { why } : {}), ...(lateRegistration ? { lateRegistration: true as const } : {}), ...(totalReset ? { totalReset: true as const } : {}), ...(notTotal ? { notTotal } : {}) };
}

/** Each route's state: its stores (A9) and its guards (A10, in vocabulary order), from one walk. */
export function routeStates(routes: readonly StoreReachRoute[], tree: SourceTree, options: { maxWalks?: number; late?: () => boolean } = {}): ActionRouteState[] {
  const program = new StoreProgram(tree, options);
  return routes.map((route) => routeStateOf(program, route));
}

/**
 * The build's route states (fingerprint v3 `routes[].stores`, `guards`): every route's, from
 * the entries its closure holds. None when middleware or a proxy refuses route mode: every
 * test runs there, so no state is read and nothing is walked (A2 reads no closure either).
 */
export function routeStatesFor(closures: RouteClosures, tree: SourceTree, options: { maxWalks?: number } = {}): Array<{ route: string } & RouteState> | null {
  if (closures.admission.some((flag) => flag === "middleware" || flag === "proxy")) return null;
  return routeStates(closures.routes.map(routeEntries), tree, options);
}
