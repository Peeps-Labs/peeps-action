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
import type { GuardFlags, RouteState } from "./bound-types";
import { reachRoute, StoreProgram, type SourceTree, type StoreReachRoute } from "./store-reach";

const ALL: GuardFlags = { sharedState: true, lateStoreTake: true, backgroundWork: true };

export function stateGuards(routes: readonly StoreReachRoute[], tree: SourceTree): Array<{ route: string; guards: GuardFlags }> {
  return routeStates(routes, tree).map(({ route, guards }) => ({ route, guards }));
}

/** Each route's state: its stores (A9) and its guards (A10), from one walk. */
export function routeStates(routes: readonly StoreReachRoute[], tree: SourceTree): RouteState[] {
  const program = new StoreProgram(tree);
  return routes.map((route) => {
    const reached = reachRoute(program, route);
    const guards = reached.unreadable ? ALL : { sharedState: reached.guards.shared, lateStoreTake: reached.guards.late, backgroundWork: reached.guards.background };
    return { route: route.route, stores: reached.stores, guards };
  });
}
