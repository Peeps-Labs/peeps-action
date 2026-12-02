/**
 * A test's direct store effects (PQA-3201 A12 review: sol 3, Opus 6): what its spec file, the
 * fixtures and hooks it takes `test` from and the helpers they import touch without a request
 * to the app (a fixture writing a file, a hook clearing a table). They go to `testEffects`'
 * `direct`, beside its bound routes' stores.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { specDirectEffects } from "../src/evidence/server/direct-effects";

const treeOf = (files: Record<string, string>) => ({
  read: (f: string) => files[f] ?? null,
  resolve: (from: string, spec: string) => {
    if (!spec.startsWith(".")) return null;
    const dir = from.replace(/[^/]+$/, "");
    const base = (dir + spec).replace(/\/\.\//g, "/").replace(/^\.\//, "");
    for (const ext of ["", ".ts"]) if (files[base + ext]) return base + ext;
    return null;
  },
});

test("a fixture that writes a file, a hook that writes the database, a test body that writes a file: each is a direct write of its spec", () => {
  const files = {
    "e2e/fixtures.ts": `import { test as base } from "@playwright/test";\nimport { writeFileSync } from "node:fs";\nexport const test = base.extend({ seed: [async ({}, use) => { writeFileSync("/tmp/seed", "1"); await use(1); }, { auto: true }] });\n`,
    "e2e/a.spec.ts": `import { test } from "./fixtures";\ntest("a", async ({ request }) => { await request.get("/x"); });\n`,
    "e2e/b.spec.ts": `import { test } from "@playwright/test";\nimport { PrismaClient } from "@prisma/client";\nconst db = new PrismaClient();\ntest.beforeEach(async () => { await db.order.deleteMany(); });\ntest("b", async ({ page }) => { await page.goto("/"); });\n`,
    "e2e/c.spec.ts": `import { test } from "@playwright/test";\ntest("c", async ({ request }) => { await request.post("/api/x"); });\n`,
  };
  const out = specDirectEffects(["e2e/a.spec.ts", "e2e/b.spec.ts", "e2e/c.spec.ts"], treeOf(files));
  assert.deepEqual(out.get("e2e/a.spec.ts"), { writes: ["store:fs"], reads: ["store:fs"] });
  assert.deepEqual(out.get("e2e/b.spec.ts"), { writes: ["store:db"], reads: ["store:db"] });
  assert.deepEqual(out.get("e2e/c.spec.ts"), { writes: [], reads: [] }, "requests only: no direct effect");
});

test("a spec, or a module it imports, that Peeps can't read may touch any store", () => {
  const files = { "e2e/a.spec.ts": `import { test } from "./missing";\ntest("a", async () => {});\n` };
  assert.deepEqual(specDirectEffects(["e2e/a.spec.ts", "e2e/gone.spec.ts"], treeOf(files)).get("e2e/gone.spec.ts"), { writes: ["store:*"], reads: ["store:*"] });
  assert.ok(specDirectEffects(["e2e/a.spec.ts"], treeOf(files)).get("e2e/a.spec.ts")!.writes.includes("store:*"));
});
