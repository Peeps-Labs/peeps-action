/** The three sets of a run, as the action sends them (PQA-3201 A7; Peeps `src/lib/repo-backed/three-sets.ts`). */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  THREE_SETS_LIMITS,
  bounded,
  boundedIsolation,
  forBatch,
  inventoryOf,
  mergeSets,
  terminalOf,
  withinWireCap,
  type IsolationEntry,
  type TerminalIdentity,
  type TestIdentity,
} from "../src/three-sets";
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
  // The same identity twice: Peeps reads the list as none, so none is sent (never a silent dedupe).
  assert.equal(bounded([one, { ...one }]), null);
});

test("bounds as Peeps' readList: title segments, serialized UTF-8 bytes, terminal enums and retries (PQA-3201 A7, review sol 11)", () => {
  const one: TestIdentity = { path: "a.spec.ts", titlePath: ["t"], project: "", repeat: 0 };
  assert.equal(bounded([{ ...one, titlePath: Array.from({ length: THREE_SETS_LIMITS.titleSegments + 1 }, () => "d") }]), null);
  assert.ok(bounded([{ ...one, titlePath: Array.from({ length: THREE_SETS_LIMITS.titleSegments }, () => "d") }]));
  // 2,000 three-byte characters a title path: under the length bound, and 6,000 bytes each in UTF-8.
  const wide = (n: number) => Array.from({ length: n }, (_, i) => ({ ...one, repeat: i % 1000, path: `p${Math.floor(i / 1000)}.spec.ts`, titlePath: ["€".repeat(2_000)] }));
  assert.ok(bounded(wide(600)), "about 3.6 MB: within the list's bytes");
  assert.equal(bounded(wide(800)), null, "about 4.8 MB of UTF-8, under 4 MiB of characters: past the list's bytes");
  const terminal: TerminalIdentity = { ...one, status: "passed", expectedStatus: "passed", retries: 0 };
  assert.ok(bounded([terminal]));
  assert.equal(bounded([{ ...terminal, retries: THREE_SETS_LIMITS.retries + 1 }]), null);
  assert.equal(bounded([{ ...terminal, retries: 0.5 }]), null);
  assert.equal(bounded([{ ...terminal, status: "flaky" as never }]), null);
  assert.equal(bounded([{ ...terminal, expectedStatus: "timedOut" as never }]), null);
});

test("isolation entries go through the same bounds, keyed by identity and retry: retry bounds, flags in ISOLATION_FLAGS order each once (PQA-3201 A7, review sol 11)", () => {
  const one: IsolationEntry = { path: "a.spec.ts", titlePath: ["t"], project: "", repeat: 0, retry: 0, flags: ["reset_first", "work_drained"] };
  assert.deepEqual(boundedIsolation([one, { ...one, retry: 1 }]), [one, { ...one, retry: 1 }], "two attempts of one test are two entries");
  assert.equal(boundedIsolation([one, { ...one }]), null, "one attempt twice");
  assert.equal(boundedIsolation([{ ...one, retry: THREE_SETS_LIMITS.retries + 1 }]), null);
  assert.equal(boundedIsolation([{ ...one, retry: -1 }]), null);
  assert.equal(boundedIsolation([{ ...one, flags: ["work_drained", "reset_first"] }]), null, "out of order");
  assert.equal(boundedIsolation([{ ...one, flags: ["reset_first", "reset_first"] }]), null, "twice");
  assert.equal(boundedIsolation([{ ...one, flags: ["clean"] }]), null, "not a flag");
  assert.ok(boundedIsolation([{ ...one, flags: [] }]));
  assert.equal(boundedIsolation([{ ...one, titlePath: Array.from({ length: THREE_SETS_LIMITS.titleSegments + 1 }, () => "d") }]), null);
  const many = Array.from({ length: THREE_SETS_LIMITS.identities + 1 }, (_, i) => ({ ...one, repeat: i % 1000, path: `p${Math.floor(i / 1000)}.spec.ts` }));
  assert.equal(boundedIsolation(many), null, "past the identities' count");
});

test("a request body within the 8 MiB wire cap: the optional lists go first, isolation before the sets, the completion itself never (PQA-3201 A7, review sol 11)", () => {
  const list = (mib: number) => ["x".repeat(mib * 1024 * 1024)];
  const body = { reportUploaded: true, executed: { mode: "targeted", tests: 1 }, effective: list(3), terminals: list(3), isolation: list(3) };
  const fit = withinWireCap(body, [["isolation"], ["effective", "terminals"]]);
  assert.deepEqual(fit.dropped, ["isolation"]);
  assert.deepEqual(Object.keys(fit.body), ["reportUploaded", "executed", "effective", "terminals"]);
  const big = withinWireCap({ ...body, effective: list(4), terminals: list(4) }, [["isolation"], ["effective", "terminals"]]);
  assert.deepEqual(big.dropped, ["isolation", "effective", "terminals"]);
  assert.deepEqual(big.body, { reportUploaded: true, executed: { mode: "targeted", tests: 1 } });
  // Multibyte: 3 Mi three-byte characters are 9 MiB on the wire.
  assert.deepEqual(withinWireCap({ sha: "x", inventory: ["€".repeat(3 * 1024 * 1024)], filter: [], leg: "l" }, [["inventory", "filter", "leg"]]), { body: { sha: "x" }, dropped: ["inventory", "filter", "leg"] });
  assert.deepEqual(withinWireCap({ sha: "x", inventory: [] }, [["inventory"]]), { body: { sha: "x", inventory: [] }, dropped: [] });
});

test("an anonymous describe keeps its empty title: one identity in the inventory, the reporter's sets and its batch (PQA-3201 A7, review sol 13)", () => {
  const anonymous: PlaywrightList = {
    config: {},
    suites: [{ title: "a.spec.ts", file: "a.spec.ts", suites: [{ title: "", file: "a.spec.ts", specs: [{ title: "works", file: "a.spec.ts", line: 2, tests: [{ projectName: "chromium" }] } as never] }] }],
  };
  const [identity] = inventoryOf(anonymous, ".");
  assert.deepEqual(identity, { path: "a.spec.ts", titlePath: ["", "works"], project: "chromium", repeat: 0 });
  // The announce names it ` › works` (`listedTestsOf`): its batch is the one that planned it, not the job's first.
  const scoped = forBatch([identity!], [
    { batchId: "one", tests: [{ path: "b.spec.ts", titlePath: "x", pwProject: "chromium" }] },
    { batchId: "two", tests: [{ path: "a.spec.ts", titlePath: " › works", pwProject: "chromium" }] },
  ]);
  assert.deepEqual(scoped.get("one"), []);
  assert.deepEqual(scoped.get("two"), [identity]);
});

test("Playwright 1.63 lists each repeat as its own spec: the inventory still counts repeats per identity, never two repeat 0s (PQA-3201 A7)", () => {
  const repeated: PlaywrightList = {
    config: {},
    suites: [{
      title: "a.spec.ts",
      file: "a.spec.ts",
      specs: (["a", "a", "b", "b"] as const).map((projectName) => ({ title: "top", file: "a.spec.ts", line: 2, tests: [{ projectName }] }) as never),
    }],
  };
  assert.deepEqual(inventoryOf(repeated, ".").map((i) => [i.project, i.repeat]), [["a", 0], ["a", 1], ["b", 0], ["b", 1]]);
});

test("a batch named twice for one test gets its identity once: a duplicate would make Peeps read the batch's list as none (PQA-3201 A7)", () => {
  const a: TestIdentity = { path: "a.spec.ts", titlePath: ["t"], project: "chromium", repeat: 0 };
  const scoped = forBatch([a], [{ batchId: "one", tests: [{ path: "a.spec.ts", titlePath: "t", pwProject: "chromium" }, { path: "a.spec.ts", titlePath: "t", pwProject: "chromium" }] }]);
  assert.deepEqual(scoped.get("one"), [a]);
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

test("a test several invocations ended: an unexpected outcome stands, else the latest; a part that is missing, unreadable or past the bounds is no set (PQA-3201 A7, review sol 14)", () => {
  const setup: TestIdentity = { path: "auth.setup.ts", titlePath: ["logs in"], project: "setup", repeat: 0 };
  const ended = (status: TerminalIdentity["status"], retries = 0): TerminalIdentity => ({ ...setup, status, expectedStatus: "passed", retries });
  assert.deepEqual(mergeSets([[ended("failed")], [ended("passed")]]), [ended("failed")], "a failure isn't hidden by a later pass");
  assert.deepEqual(mergeSets([[ended("passed")], [ended("timedOut")]]), [ended("timedOut")]);
  assert.deepEqual(mergeSets([[ended("failed")], [ended("timedOut")]]), [ended("timedOut")], "of two, the latest");
  assert.deepEqual(mergeSets([[ended("passed", 0)], [ended("passed", 2)]]), [ended("passed", 2)], "all passed: the latest");
  assert.equal(mergeSets([[ended("passed")], undefined]), null);
  // test.fail(): the expected failure is the healthy outcome; an unexpected pass stands over it.
  const failing = (status: TerminalIdentity["status"]): TerminalIdentity => ({ ...setup, status, expectedStatus: "failed", retries: 0 });
  assert.deepEqual(mergeSets([[failing("passed")], [failing("failed")]]), [failing("passed")]);
});

test("readSets: invocation files in the order they were written, not by pid; one missing or unreadable is no set, and nothing throws out of completion (PQA-3201 A7, review sol 14)", async (t) => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { readSets } = await import("../src/report");
  const dir = await mkdtemp(path.join(tmpdir(), "peeps-sets-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const a: TestIdentity = { path: "a.spec.ts", titlePath: ["t"], project: "", repeat: 0 };
  const ended = (status: TerminalIdentity["status"]): TerminalIdentity => ({ ...a, status, expectedStatus: "passed", retries: 0 });
  // pid 1000 wrote first and pid 900 last: by name, pid 900's file sorts last.
  await writeFile(path.join(dir, "effective-1000-1700000000000.json"), JSON.stringify([a]));
  await writeFile(path.join(dir, "terminals-1000-1700000000500.json"), JSON.stringify([ended("failed")]));
  await writeFile(path.join(dir, "effective-900-1700000001000.json"), JSON.stringify([a]));
  await writeFile(path.join(dir, "terminals-900-1700000001500.json"), JSON.stringify([ended("timedOut")]));
  assert.deepEqual(await readSets(dir, 2), { effective: [a], terminals: [ended("timedOut")] });
  // A third invocation ran and wrote its plan, but never its terminals.
  await writeFile(path.join(dir, "effective-1100-1700000002000.json"), JSON.stringify([a]));
  assert.deepEqual(await readSets(dir, 3), { effective: [a], terminals: null });
  // An invocation that wrote nothing at all.
  assert.deepEqual(await readSets(dir, 4), { effective: null, terminals: null });
  // Unreadable JSON: that set is none, and readSets still answers.
  await writeFile(path.join(dir, "terminals-1100-1700000002500.json"), "{not json");
  assert.deepEqual(await readSets(dir, 3), { effective: [a], terminals: null });
  assert.deepEqual(await readSets(path.join(dir, "missing"), 1), { effective: null, terminals: null });
});

// Review (sol 15): the announce names the tested merge commit's tree at codec 3, for S3b.
test("the tested tree: the merge commit's tree SHA as git gives it; anything else, or a failing git, is none", async () => {
  const { testedTreeSha } = await import("../src/three-sets");
  const tree = "a".repeat(40);
  const asked: string[][] = [];
  assert.equal(await testedTreeSha(async (...args) => (asked.push(args), `${tree}\n`), "c".repeat(40)), tree);
  assert.deepEqual(asked, [["rev-parse", "--verify", "--quiet", `${"c".repeat(40)}^{tree}`]]);
  assert.equal(await testedTreeSha(async () => "b".repeat(64), "c".repeat(40)), "b".repeat(64), "a SHA-256 repository");
  for (const answer of ["", "not-a-sha", "A".repeat(40), `${tree} extra`]) assert.equal(await testedTreeSha(async () => answer, "c".repeat(40)), null, answer);
  assert.equal(await testedTreeSha(async () => { throw new Error("no such commit"); }, "c".repeat(40)), null);
  assert.equal(await testedTreeSha(async () => tree, "--upload-pack=evil"), null, "only a commit SHA is asked about");
});
