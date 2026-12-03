/**
 * A test's store effects from the routes it reaches (PQA-3201 A9). Parser-free: the action's
 * own process composes them for a recording's v3 footprints (A12); the scanner's store reach
 * re-exports it.
 */
import type { RouteState, TestEffects } from "./bound-types";

type RouteStores = { route: string } & Pick<RouteState, "stores">;

const ALL_STORES = "store:*";
/** The ids a write can reach without naming a store: every store, every process store. */
const BLIND_IDS = new Set([ALL_STORES, "store:process:*"]);
const ACCESS = { reader: "reader", registers: "registers" } as const;

/**
 * A test's effects from the routes it reaches, its fixtures', hooks' and teardown's included
 * (A5 says which), and the stores its own code touches directly (a fixture writing a file).
 * Writer and handle are writes; a registration only read is a read (its membership write is
 * the route record's `registers`). Every store it touches is also a read: a write
 * can depend on what was there (Dispatch Board advances the counter it read). A route not in
 * the table is unbounded. A route in `blind` (a total reset whose answer the fixture proves it
 * never reads) writes its every-store ids without reading them.
 */
export function testEffects(routes: readonly RouteStores[], reached: readonly string[], direct: TestEffects = { writes: [], reads: [] }, blind: ReadonlySet<string> = new Set()): TestEffects {
  const table = new Map(routes.map((r) => [r.route, r.stores]));
  const writes = new Set<string>(direct.writes);
  const reads = new Set<string>([...direct.reads, ...direct.writes]);
  for (const id of reached) {
    const stores = table.get(id);
    if (!stores) {
      writes.add(ALL_STORES);
      reads.add(ALL_STORES);
      continue;
    }
    // A registration only read writes membership, not the value: it is a read here, and the
    // route record keeps `registers` for Peeps to tell membership apart (BUILD-PLAN §10).
    for (const { id: store, access } of stores) {
      // A blind total reset (rule D, Fable q-allroutes 3): its every-store write reads nothing, as
      // its answer reaches no assertion, branch or retry. Its other stores are reads as ever.
      if (blind.has(id) && access === "writer" && BLIND_IDS.has(store)) {
        writes.add(store);
        continue;
      }
      reads.add(store);
      if (access !== ACCESS.reader && access !== ACCESS.registers) writes.add(store);
    }
  }
  return { writes: [...writes].sort(), reads: [...reads].sort() };
}
