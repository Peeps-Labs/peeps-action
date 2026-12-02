/** The three sets of a run, as the action sends them (PQA-3201 A7; Peeps `src/lib/repo-backed/three-sets.ts`). */
import { test } from "node:test";
import assert from "node:assert/strict";

import { THREE_SETS_LIMITS, bounded, forBatch, inventoryOf, mergeSets, terminalOf, type TestIdentity } from "../src/three-sets";
import type { PlaywrightList } from "../src/inventory";

const list: PlaywrightList = {
  config: { projects: [{ name: "chromium" }, { name: "setup" }] },
  suites: [
    {
      title: "shop.spec.ts",
      file: "shop.spec.ts",
      specs: [{ title: "top", file: "shop.spec.ts", line: 1, tests: [{ projectName: "chromium" }] } as never],
      suites: [
        {
          title: "checkout",
          file: "shop.spec.ts",
          specs: [
            // --repeat-each 2: two tests per project, in repeat order.
            { title: "pays", file: "shop.spec.ts", line: 3, tests: [{ projectName: "chromium" }, { projectName: "chromium" }, { projectName: "setup" }] } as never,
          ],
        },
      ],
    },
  ],
};

test("the inventory: every identity the repository config lists, every project, repeats apart, titles not joined", () => {
  assert.deepEqual(inventoryOf(list, "e2e"), [
    { path: "e2e/shop.spec.ts", titlePath: ["top"], project: "chromium", repeat: 0 },
    { path: "e2e/shop.spec.ts", titlePath: ["checkout", "pays"], project: "chromium", repeat: 0 },
    { path: "e2e/shop.spec.ts", titlePath: ["checkout", "pays"], project: "chromium", repeat: 1 },
    { path: "e2e/shop.spec.ts", titlePath: ["checkout", "pays"], project: "setup", repeat: 0 },
  ]);
  assert.deepEqual(inventoryOf(list, ".").map((i) => i.path), ["shop.spec.ts", "shop.spec.ts", "shop.spec.ts", "shop.spec.ts"]);
});

test("a list past Peeps' bounds isn't sent: Peeps would read it as none", () => {
  const one: TestIdentity = { path: "a.spec.ts", titlePath: ["t"], project: "", repeat: 0 };
  assert.deepEqual(bounded([one]), [one]);
  assert.equal(bounded(Array.from({ length: THREE_SETS_LIMITS.identities + 1 }, (_, i) => ({ ...one, repeat: i % 1000, titlePath: [`t${i}`] }))), null);
  assert.equal(bounded([{ ...one, titlePath: ["x".repeat(THREE_SETS_LIMITS.titlePath + 1)] }]), null);
  assert.equal(bounded([{ ...one, path: "" }]), null);
  assert.equal(bounded([{ ...one, repeat: THREE_SETS_LIMITS.repeat + 1 }]), null);
  // The same identity twice is one.
  assert.deepEqual(bounded([one, { ...one }]), [one]);
});

test("a test's terminal: its last attempt's status, its expected status and the retries it took", () => {
  const identity: TestIdentity = { path: "a.spec.ts", titlePath: ["t"], project: "chromium", repeat: 0 };
  assert.deepEqual(terminalOf(identity, { status: "passed", retry: 2 }, "passed"), { ...identity, status: "passed", expectedStatus: "passed", retries: 2 });
  assert.deepEqual(terminalOf(identity, { status: "skipped", retry: 0 }, "skipped"), { ...identity, status: "skipped", expectedStatus: "skipped", retries: 0 });
});

test("each batch gets the identities of its own tests, by the announce's identity; one no batch planned goes to the job's first batch only, so the run names it once", () => {
  const a: TestIdentity = { path: "a.spec.ts", titlePath: ["d", "t"], project: "chromium", repeat: 0 };
  const b: TestIdentity = { path: "b.spec.ts", titlePath: ["t"], project: "chromium", repeat: 1 };
  const stray: TestIdentity = { path: "c.spec.ts", titlePath: ["made at run time"], project: "chromium", repeat: 0 };
  const batches = [
    { batchId: "one", tests: [{ path: "a.spec.ts", titlePath: "d › t", pwProject: "chromium" }] },
    { batchId: "two", tests: [{ path: "b.spec.ts", titlePath: "t", pwProject: "chromium" }] },
  ];
  const scoped = forBatch([a, b, stray], batches);
  assert.deepEqual(scoped.get("one"), [a, stray]);
  assert.deepEqual(scoped.get("two"), [b]);
});

test("a run's set from each Playwright process's file: their union; one process past the bounds, or none at all, is no set", () => {
  const a: TestIdentity = { path: "a.spec.ts", titlePath: ["t"], project: "", repeat: 0 };
  const b: TestIdentity = { path: "b.spec.ts", titlePath: ["t"], project: "", repeat: 0 };
  assert.deepEqual(mergeSets([[a], [b, a]]), [a, b]);
  assert.equal(mergeSets([[a], null]), null);
  assert.equal(mergeSets([]), null);
});

test("each batch's completion fields: its effective plan, its terminals and its attempts' isolation bits; a set that couldn't be read is left out", async () => {
  const { completionFields } = await import("../src/three-sets");
  const a: TestIdentity = { path: "a.spec.ts", titlePath: ["t"], project: "chromium", repeat: 0 };
  const b: TestIdentity = { path: "b.spec.ts", titlePath: ["t"], project: "chromium", repeat: 0 };
  const batches = [
    { batchId: "one", tests: [{ path: "a.spec.ts", titlePath: "t", pwProject: "chromium" }] },
    { batchId: "two", tests: [{ path: "b.spec.ts", titlePath: "t", pwProject: "chromium" }] },
  ];
  const terminal = { ...a, status: "passed" as const, expectedStatus: "passed" as const, retries: 0 };
  const fields = completionFields(batches, { effective: [a, b], terminals: [terminal], isolation: [{ ...b, retry: 1, flags: ["reset_first"] }] });
  assert.deepEqual(fields.get("one"), { effective: [a], terminals: [terminal], isolation: [] });
  assert.deepEqual(fields.get("two"), { effective: [b], terminals: [], isolation: [{ ...b, retry: 1, flags: ["reset_first"] }] });
  assert.deepEqual(completionFields(batches, { effective: null, terminals: [terminal], isolation: null }).get("one"), { terminals: [terminal] });
});
