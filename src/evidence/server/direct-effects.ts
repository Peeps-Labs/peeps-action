/**
 * A test's direct store effects (PQA-3201 A12; BUILD-PLAN A9 "plus its fixtures, hooks and
 * teardown"): what its spec file touches without a request to the app. The spec is read as an
 * entry, as a route's module is: its test bodies, hooks and the fixtures and helpers it
 * imports, followed through the store reach's own rules. A spec Peeps can't read, or code it
 * can't follow, may touch any store. Every test of a spec gets the spec's effects: Peeps
 * can't tell which test a hook or a fixture ran for, so each could have.
 */
import type { TestEffects } from "./bound-types";
import { reachRoute, StoreProgram, type SourceTree } from "./store-reach";
import { testEffects } from "./test-effects";

const EVERY_STORE: TestEffects = { writes: ["store:*"], reads: ["store:*"] };

export function specDirectEffects(specs: readonly string[], tree: SourceTree, options: { maxWalks?: number } = {}): Map<string, TestEffects> {
  const program = new StoreProgram(tree, options);
  const out = new Map<string, TestEffects>();
  for (const spec of specs) {
    if (tree.read(spec) === null) {
      out.set(spec, EVERY_STORE);
      continue;
    }
    const { stores } = reachRoute(program, { route: spec, entries: [spec] });
    out.set(spec, testEffects([{ route: spec, stores }], [spec]));
  }
  return out;
}
