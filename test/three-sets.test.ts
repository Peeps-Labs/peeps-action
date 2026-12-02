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

const digests = (a: string) => [
  { component: "app_start" as const, digest: `${a}000000000000000`.slice(0, 16) },
  { component: "workers" as const, digest: "1111111111111111" },
];
const legInput = {
  job: "e2e",
  platform: "linux",
  arch: "x64",
  node: "22.11.0",
  harness: [
    { projectId: "p1", digests: digests("a") },
    { projectId: "p2", digests: digests("b") },
  ],
};

test("the announce's leg: an opaque hash Peeps reads (16–128 of [A-Za-z0-9_-]), the same whatever order the projects and digests came in (PQA-3201 A7)", async () => {
  const { legOf } = await import("../src/three-sets");
  const leg = legOf(legInput);
  assert.ok(leg && /^[A-Za-z0-9_-]{16,128}$/.test(leg), String(leg));
  const shuffled = { ...legInput, harness: [...legInput.harness].reverse().map((p) => ({ ...p, digests: [...p.digests].reverse() })) };
  assert.equal(legOf(shuffled), leg);
  // A Node patch release is the same leg; a major isn't.
  assert.equal(legOf({ ...legInput, node: "22.12.1" }), leg);
  for (const other of [{ job: "e2e-2" }, { platform: "darwin" }, { arch: "arm64" }, { node: "24.0.0" }, { harness: [legInput.harness[0]!, { projectId: "p2", digests: digests("c") }] }]) {
    assert.notEqual(legOf({ ...legInput, ...other }), leg, JSON.stringify(other));
  }
});

test("no leg without every project's harness digests: Peeps infers the leg then, rather than one attempt reading as another leg (PQA-3201 A7)", async () => {
  const { legOf } = await import("../src/three-sets");
  assert.equal(legOf({ ...legInput, harness: null }), null);
  assert.equal(legOf({ ...legInput, harness: [legInput.harness[0]!, { projectId: "p2", digests: null }] }), null);
  assert.equal(legOf({ ...legInput, harness: [] }), null);
});

test("the announce's filter: what can leave tests out of this job's full run; a config that shards is the only one this action's command carries (PQA-3201 A7)", async () => {
  const { filterOf } = await import("../src/three-sets");
  assert.deepEqual(filterOf({}), []);
  assert.deepEqual(filterOf({ shard: null }), []);
  assert.deepEqual(filterOf({ shard: { current: 1, total: 1 } }), []);
  assert.deepEqual(filterOf({ shard: { current: 2, total: 3 } }), ["shard"]);
});

/** A two-file suite, as the --list of a config sharding 1/2 lists it, and as the same --list with --shard=1/1. */
const spec = (file: string): PlaywrightList["suites"][number] => ({
  title: file,
  file,
  specs: [{ title: "works", file, line: 1, tests: [{ projectName: "chromium" }] } as never],
});
const whole: PlaywrightList = { config: { projects: [{ name: "chromium" }], shard: { current: 1, total: 1 } }, suites: [spec("a.spec.ts"), spec("b.spec.ts")] };
const shardOne: PlaywrightList = { config: { projects: [{ name: "chromium" }], shard: { current: 1, total: 2 } }, suites: [spec("a.spec.ts")] };

test("a sharded job announces its own shard's tests, the whole inventory, filter shard and its leg (PQA-3201 A7)", async () => {
  const { announceSetsOf } = await import("../src/three-sets");
  const fields = announceSetsOf({ codecVersion: 3, list: shardOne, whole, rootDir: "e2e", leg: "0123456789abcdef0123" });
  assert.deepEqual(fields.inventory?.map((i) => i.path), ["e2e/a.spec.ts", "e2e/b.spec.ts"]);
  assert.deepEqual(fields.filter, ["shard"]);
  assert.equal(fields.leg, "0123456789abcdef0123");
  // An unsharded job: the inventory is its own list, and nothing filters it.
  assert.deepEqual(announceSetsOf({ codecVersion: 3, list: whole, whole, rootDir: "e2e", leg: null }), {
    inventory: inventoryOf(whole, "e2e"),
    filter: [],
  });
});

test("leg and filter go only with the inventory: not below version 3, nor when the whole list couldn't be read or is past Peeps' bounds (PQA-3201 A7)", async () => {
  const { announceSetsOf } = await import("../src/three-sets");
  assert.deepEqual(announceSetsOf({ codecVersion: 2, list: shardOne, whole, rootDir: ".", leg: "0123456789abcdef0123" }), {});
  assert.deepEqual(announceSetsOf({ codecVersion: 3, list: shardOne, whole: null, rootDir: ".", leg: "0123456789abcdef0123" }), {});
  const huge: PlaywrightList = { config: {}, suites: [{ title: "x", file: "x", specs: [{ title: "t".repeat(THREE_SETS_LIMITS.titlePath + 1), file: "x", line: 1, tests: [{}] } as never] }] };
  assert.deepEqual(announceSetsOf({ codecVersion: 3, list: huge, whole: huge, rootDir: ".", leg: "0123456789abcdef0123" }), {});
});

test("a project Peeps asked to record whose upload got no receipt reads as unread: no leg, never a leg over fewer projects (PQA-3201 A7)", async () => {
  const { legOf, legHarnessOf } = await import("../src/three-sets");
  const asked = [{ projectId: "p1" }, { projectId: "p2" }];
  const harness = legHarnessOf(asked, [{ projectId: "p1", harness: digests("a") }]);
  assert.deepEqual(harness, [{ projectId: "p1", digests: digests("a") }, { projectId: "p2", digests: null }]);
  assert.equal(legOf({ ...legInput, harness }), null);
  assert.equal(legHarnessOf(asked, null), null);
  assert.equal(legOf({ ...legInput, harness: legHarnessOf(asked, [{ projectId: "p1", harness: digests("a") }, { projectId: "p2", harness: digests("b") }]) }), legOf(legInput));
});

test("two shards of one job are two legs: the config's shard is part of the leg; no shard and 1/1 are the same leg (PQA-3201 A7, BUILD-PLAN §10)", async () => {
  const { legOf } = await import("../src/three-sets");
  const one = legOf({ ...legInput, shard: { current: 1, total: 2 } });
  const two = legOf({ ...legInput, shard: { current: 2, total: 2 } });
  assert.ok(one && two && /^[A-Za-z0-9_-]{16,128}$/.test(one));
  assert.notEqual(one, two);
  assert.notEqual(one, legOf(legInput));
  assert.notEqual(legOf({ ...legInput, shard: { current: 1, total: 3 } }), one);
  assert.equal(legOf({ ...legInput, shard: null }), legOf(legInput));
  assert.equal(legOf({ ...legInput, shard: { current: 1, total: 1 } }), legOf(legInput));
});
