/** The enrichment's caller side of route states (PQA-3201 A-final carry-overs, BUILD-PLAN §10): workspace packages, a deadline, a failure that keeps v3. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { routeStatesUnder, workspaceLocal } from "../src/evidence/enrich";
import type { RouteClosures } from "../src/evidence/server/bound-types";

const closures = (admission: RouteClosures["admission"] = []): RouteClosures => ({
  routes: [
    { id: "route:/a", closure: ["file:app/a/page.tsx"], outputs: [], consumers: [], navigates: [], flags: [] },
    { id: "route:/b", closure: ["file:app/b/page.tsx"], outputs: [], consumers: [], navigates: [], flags: [] },
  ],
  admission,
  closureBudgetExceeded: false,
  unplaced: [],
});
const SOURCES: Record<string, string> = {
  "app/a/page.tsx": "export default function P() { return null; }\n",
  "app/b/page.tsx": "export default function P() { return null; }\n",
};
const tree = { read: (f: string) => SOURCES[f] ?? null, resolve: () => null };
const WORST = { stores: [{ id: "store:*", access: "writer" }], guards: ["shared_state", "late_store_take", "background_work"] };

test("workspace package names are the repository's own code: unresolved, they touch every store; any other package stays a package", () => {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["apps/*", "packages/*"] }),
    "packages/ui/package.json": JSON.stringify({ name: "@acme/ui" }),
    "apps/web/package.json": JSON.stringify({ name: "web" }),
    "node_modules/react/package.json": JSON.stringify({ name: "react" }),
  };
  const local = workspaceLocal(Object.keys(files), (f) => files[f]!);
  assert.equal(local("@acme/ui"), true);
  assert.equal(local("@acme/ui/button"), true);
  assert.equal(local("web"), true);
  assert.equal(local("react"), false);
  assert.equal(local("@acme/uikit"), false);
});

test("route states run under the caller's deadline: a route not reached in time is every store and every guard, never dropped", () => {
  let calls = 0;
  // The deadline is asked before each route and before each walk inside it (review sol 8): route
  // a takes three questions (before it, its module, its export); b's first question is the fourth.
  const got = routeStatesUnder(closures(), tree, () => ++calls > 3);
  assert.deepEqual(got!.map((s) => s.route), ["route:/a", "route:/b"]);
  assert.deepEqual({ stores: got![1]!.stores, guards: got![1]!.guards }, WORST);
  assert.notDeepEqual({ stores: got![0]!.stores, guards: got![0]!.guards }, WORST);
});

test("a route states walk that throws gives every route every store and guard: the fingerprint stays v3, never v1", () => {
  const broken = { read: () => { throw new Error("boom"); }, resolve: () => { throw new Error("boom"); } };
  const got = routeStatesUnder(closures(), broken as never, () => false);
  assert.deepEqual(got!.map((s) => ({ route: s.route, stores: s.stores, guards: s.guards })), [{ route: "route:/a", ...WORST }, { route: "route:/b", ...WORST }]);
});

test("under middleware or a proxy no state is read: route mode is refused, as before", () => {
  assert.equal(routeStatesUnder(closures(["proxy"]), tree, () => false), null);
});

// BUILD-PLAN §10 (membership vs value): what A11's drained bit and the logs read reaches them
// through the live path: a late registration's flag and each route's why.
test("route states keep each route's why and lateRegistration; a deadline or throw is the worst state, with why", async () => {
  const { BENCH, sourceTree } = await import("./support/store-tree");
  const page = `import { resolveVariant } from "@/lib/variant";\nexport default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {\n  const sp = await searchParams;\n  return <p>{await resolveVariant(sp, ["a"])}</p>;\n}\n`;
  const late: RouteClosures = { ...closures(), routes: [{ id: "route:/v", closure: ["file:app/v/page.tsx"], outputs: [], consumers: [], navigates: [], flags: [] }, closures().routes[1]!] };
  const got = routeStatesUnder(late, sourceTree({ ...BENCH, "app/v/page.tsx": page, "app/b/page.tsx": SOURCES["app/b/page.tsx"]! }), () => false) as Array<{ lateRegistration?: true; why?: object }>;
  assert.equal(got[0]!.lateRegistration, true);
  assert.equal(got[1]!.lateRegistration, undefined);
  let calls = 0;
  const cut = routeStatesUnder(closures(), tree, () => ++calls > 1) as Array<{ lateRegistration?: true; why?: Record<string, string> }>;
  assert.equal(cut[1]!.lateRegistration, true);
  assert.match(cut[1]!.why?.["store:*"] ?? "", /deadline/);
});

test("a deadline that passes inside a route's walk gives that route the worst state, not a dropped fingerprint (review sol 8)", async () => {
  const { BENCH, sourceTree } = await import("./support/store-tree");
  let checks = 0;
  const one: RouteClosures = { ...closures(), routes: [{ id: "route:/d", closure: ["file:app/c/timing/dispatch-board/page.tsx"], outputs: [], consumers: [], navigates: [], flags: [] }] };
  // The first check (between routes) passes; the next (inside the walk) is past the deadline.
  const got = routeStatesUnder(one, sourceTree(BENCH), () => ++checks > 1) as Array<{ stores: unknown; why?: Record<string, string> }>;
  assert.deepEqual(got[0]!.stores, [{ id: "store:*", access: "writer" }]);
  assert.match(got[0]!.why?.["store:*"] ?? "", /deadline/);
});
