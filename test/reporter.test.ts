import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FullConfig, Suite, TestCase, TestResult } from "@playwright/test/reporter";

import PeepsCiReporter, { type PlanFile } from "../src/reporter";

/** Just enough of Playwright's TestCase for the reporter's identity math. */
function fakeTest(rootDir: string, retries: number): TestCase {
  return {
    title: "checkout works",
    retries,
    expectedStatus: "passed",
    location: { file: path.join(rootDir, "shop.spec.ts"), line: 1, column: 1 },
    titlePath: () => ["", "chromium", "shop.spec.ts", "checkout works"],
    parent: { project: () => ({ name: "chromium" }) },
  } as unknown as TestCase;
}

function fakeResult(retry: number, status: TestResult["status"]): TestResult {
  return {
    retry,
    status,
    duration: 12.4,
    startTime: new Date(),
    parallelIndex: 0,
    errors: status === "passed" ? [] : [{ message: "boom", stack: "at x" }],
  } as unknown as TestResult;
}

test("every test_end carries the attempt's retry index, so Peeps can tell a pass after a retry from a clean one", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "peeps-reporter-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plan: PlanFile = {
    peepsUrl: "https://peeps.test",
    rootDir: "e2e",
    runs: [{
      runId: "run-1", path: "e2e/shop.spec.ts", titlePath: "checkout works", pwProject: "chromium",
      credential: { exp: 1, sig: "s" },
    }],
  };
  const planFile = path.join(dir, "plan.json");
  await writeFile(planFile, JSON.stringify(plan));
  process.env.PEEPS_PLAN_FILE = planFile;

  const bodies: Array<{ events: Array<Record<string, unknown>> }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    delete process.env.PEEPS_PLAN_FILE;
  });

  const reporter = new PeepsCiReporter();
  const rootDir = path.join(dir, "e2e");
  reporter.onBegin({ rootDir } as FullConfig, {} as Suite);
  const spec = fakeTest(rootDir, 1);
  reporter.onTestBegin(spec);
  reporter.onTestEnd(spec, fakeResult(0, "failed"));
  reporter.onTestBegin(spec);
  reporter.onTestEnd(spec, fakeResult(1, "passed"));
  await reporter.onEnd();

  const events = bodies.flatMap((b) => b.events);
  assert.deepEqual(
    events.map((e) => [e.type, e.status, e.retry]),
    [
      ["run_start", undefined, undefined],
      ["test_start", undefined, undefined],
      ["test_end", "failed", 0],
      ["test_start", undefined, undefined],
      ["test_end", "passed", 1],
      ["run_end", undefined, undefined],
    ],
  );
});

/** A reporter on a one-test plan, and what it has sent. */
async function reporterFor(t: TestContext, narrowed: boolean) {
  const dir = await mkdtemp(path.join(tmpdir(), "peeps-reporter-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plan: PlanFile = {
    peepsUrl: "https://peeps.test",
    rootDir: "e2e",
    runs: [{
      runId: "run-1", path: "e2e/shop.spec.ts", titlePath: "checkout works", pwProject: "chromium",
      credential: { exp: 1, sig: "s" },
    }],
    ...(narrowed ? { narrowed } : {}),
  };
  const planFile = path.join(dir, "plan.json");
  await writeFile(planFile, JSON.stringify(plan));
  process.env.PEEPS_PLAN_FILE = planFile;
  const sent: Array<Record<string, unknown>> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    sent.push(...(JSON.parse(init.body) as { events: Array<Record<string, unknown>> }).events);
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    delete process.env.PEEPS_PLAN_FILE;
  });
  const reporter = new PeepsCiReporter();
  const rootDir = path.join(dir, "e2e");
  reporter.onBegin({ rootDir } as FullConfig, {} as Suite);
  return { reporter, spec: fakeTest(rootDir, 1), types: () => sent.map((e) => (e.type === "test_end" ? e.status : e.type)) };
}

test("narrowed: an interrupted attempt is the last, though a retry is left (maxFailures, a global timeout)", async (t) => {
  const { reporter, spec, types } = await reporterFor(t, true);
  reporter.onTestBegin(spec);
  reporter.onTestEnd(spec, fakeResult(0, "interrupted"));
  await reporter.onEnd();
  assert.deepEqual(types(), ["run_start", "test_start", "interrupted", "run_end"]);
});

test("narrowed: a retry the run stopped before reaching closes at the end, on the attempt it has", async (t) => {
  const { reporter, spec, types } = await reporterFor(t, true);
  reporter.onTestBegin(spec);
  reporter.onTestEnd(spec, fakeResult(0, "failed"));
  await reporter.onEnd();
  assert.deepEqual(types(), ["run_start", "test_start", "failed", "run_end"]);
});

test("narrowed: a retry that does run keeps the run open until it ends, and closes once", async (t) => {
  const { reporter, spec, types } = await reporterFor(t, true);
  reporter.onTestBegin(spec);
  reporter.onTestEnd(spec, fakeResult(0, "failed"));
  reporter.onTestBegin(spec);
  reporter.onTestEnd(spec, fakeResult(1, "passed"));
  await reporter.onEnd();
  assert.deepEqual(types(), ["run_start", "test_start", "failed", "test_start", "passed", "run_end"]);
});

test("narrowed: an attempt with no end at all stays open, because nothing says how it finished", async (t) => {
  const { reporter, spec, types } = await reporterFor(t, true);
  reporter.onTestBegin(spec);
  await reporter.onEnd();
  assert.deepEqual(types(), ["run_start", "test_start"]);
});

test("not narrowed: a retry that never ran and an interrupted attempt leave the run open, as today", async (t) => {
  const { reporter, spec, types } = await reporterFor(t, false);
  reporter.onTestBegin(spec);
  reporter.onTestEnd(spec, fakeResult(0, "interrupted"));
  await reporter.onEnd();
  assert.deepEqual(types(), ["run_start", "test_start", "interrupted"]);
});

test("each attempt's record carries when it began and ended, its repeat and its status: the isolation evidence's windows (PQA-3201 A11)", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "peeps-reporter-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const evidence = path.join(dir, "evidence");
  await import("node:fs/promises").then((fs) => fs.mkdir(evidence));
  const plan: PlanFile = {
    peepsUrl: "https://peeps.test",
    rootDir: "e2e",
    runs: [{ runId: "run-1", path: "e2e/shop.spec.ts", titlePath: "checkout works", pwProject: "chromium", credential: { exp: 1, sig: "s" } }],
    evidence: { dir: evidence },
  };
  const planFile = path.join(dir, "plan.json");
  await writeFile(planFile, JSON.stringify(plan));
  process.env.PEEPS_PLAN_FILE = planFile;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    delete process.env.PEEPS_PLAN_FILE;
  });
  const reporter = new PeepsCiReporter();
  const rootDir = path.join(dir, "e2e");
  reporter.onBegin({ rootDir } as FullConfig, {} as Suite);
  const spec = Object.assign(fakeTest(rootDir, 1), { id: "t-1", repeatEachIndex: 2 });
  const before = Date.now();
  reporter.onTestBegin(spec, fakeResult(0, "failed"));
  reporter.onTestEnd(spec, fakeResult(0, "failed"));
  reporter.onTestBegin(spec, fakeResult(1, "passed"));
  reporter.onTestEnd(spec, fakeResult(1, "passed"));
  await reporter.onEnd();
  const { readdir, readFile } = await import("node:fs/promises");
  const records = await Promise.all((await readdir(evidence)).sort().map(async (name) => JSON.parse(await readFile(path.join(evidence, name), "utf8"))));
  assert.deepEqual(records.map((r) => [r.retry, r.repeatEachIndex, r.status]), [[0, 2, "failed"], [1, 2, "passed"]]);
  for (const r of records) assert.ok(r.beginMs >= before && r.endMs >= r.beginMs, JSON.stringify(r));
  assert.ok(records[1].beginMs >= records[0].endMs, "the retry began after the first try ended");
  // The worker's own clock bounds each window, with the slot that ran it (review sol 5, Opus A11-1/2).
  for (const r of records) assert.ok(typeof r.workerEndMs === "number" && r.workerEndMs >= r.workerStartMs && r.parallelIndex === 0, JSON.stringify(r));
});

test("the three sets (PQA-3201 A7): the effective plan Playwright will run, and a terminal for every test it ended, unplanned ones too", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "peeps-reporter-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sets = path.join(dir, "sets");
  await import("node:fs/promises").then((fs) => fs.mkdir(sets));
  const plan: PlanFile = {
    peepsUrl: "https://peeps.test",
    rootDir: "e2e",
    runs: [{ runId: "run-1", path: "e2e/shop.spec.ts", titlePath: "checkout works", pwProject: "chromium", credential: { exp: 1, sig: "s" } }],
    sets: { dir: sets },
  };
  const planFile = path.join(dir, "plan.json");
  await writeFile(planFile, JSON.stringify(plan));
  process.env.PEEPS_PLAN_FILE = planFile;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    delete process.env.PEEPS_PLAN_FILE;
  });
  const rootDir = path.join(dir, "e2e");
  const planned = Object.assign(fakeTest(rootDir, 1), { id: "t-1", repeatEachIndex: 0 });
  const stray = Object.assign(fakeTest(rootDir, 0), {
    id: "t-2",
    repeatEachIndex: 3,
    title: "made at run time",
    titlePath: () => ["", "chromium", "shop.spec.ts", "made at run time"],
  });
  const reporter = new PeepsCiReporter();
  // The stray isn't in the effective plan Playwright began with: a terminal absent from the plan.
  reporter.onBegin({ rootDir } as FullConfig, { allTests: () => [planned] } as unknown as Suite);
  reporter.onTestBegin(planned, fakeResult(0, "failed"));
  reporter.onTestEnd(planned, fakeResult(0, "failed"));
  reporter.onTestBegin(planned, fakeResult(1, "passed"));
  reporter.onTestEnd(planned, fakeResult(1, "passed"));
  reporter.onTestBegin(stray, fakeResult(0, "passed"));
  reporter.onTestEnd(stray, fakeResult(0, "passed"));
  await reporter.onEnd();
  const { readFile, readdir } = await import("node:fs/promises");
  const read = async (prefix: string) => {
    const files = (await readdir(sets)).filter((n) => n.startsWith(`${prefix}-`));
    assert.equal(files.length, 1, files.join(", "));
    return JSON.parse(await readFile(path.join(sets, files[0]!), "utf8"));
  };
  assert.deepEqual(await read("effective"), [{ path: "e2e/shop.spec.ts", titlePath: ["checkout works"], project: "chromium", repeat: 0 }]);
  assert.deepEqual(await read("terminals"), [
    { path: "e2e/shop.spec.ts", titlePath: ["checkout works"], project: "chromium", repeat: 0, status: "passed", expectedStatus: "passed", retries: 1 },
    { path: "e2e/shop.spec.ts", titlePath: ["made at run time"], project: "chromium", repeat: 3, status: "passed", expectedStatus: "passed", retries: 0 },
  ]);
});

test("an anonymous describe: the reporter's sets keep its empty title as the inventory does, and its run is still reported (PQA-3201 A7, review sol 13)", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "peeps-reporter-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sets = path.join(dir, "sets");
  await import("node:fs/promises").then((fs) => fs.mkdir(sets));
  // The plan file holds the reporter's title, `withReporterTitles` (narrow.ts): Playwright's titlePath() drops the anonymous describe.
  const plan: PlanFile = {
    peepsUrl: "https://peeps.test",
    rootDir: "e2e",
    runs: [{ runId: "run-1", path: "e2e/shop.spec.ts", titlePath: "checkout works", pwProject: "chromium", credential: { exp: 1, sig: "s" } }],
    sets: { dir: sets },
  };
  const planFile = path.join(dir, "plan.json");
  await writeFile(planFile, JSON.stringify(plan));
  process.env.PEEPS_PLAN_FILE = planFile;
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    sent.push(...(JSON.parse(init.body) as { events: Array<{ type: string }> }).events.map((e) => e.type));
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    delete process.env.PEEPS_PLAN_FILE;
  });
  const rootDir = path.join(dir, "e2e");
  // Playwright's structure for `test.describe(() => test("checkout works"))`: the describe is a suite titled "".
  const project = { type: "project", title: "chromium", project: () => ({ name: "chromium" }) };
  const file = { type: "file", title: "shop.spec.ts", parent: project, project: () => ({ name: "chromium" }), location: { file: path.join(rootDir, "shop.spec.ts") } };
  const describe = { type: "describe", title: "", parent: file, project: () => ({ name: "chromium" }) };
  const spec = Object.assign(fakeTest(rootDir, 0), { id: "t-1", repeatEachIndex: 0, parent: describe });
  const reporter = new PeepsCiReporter();
  reporter.onBegin({ rootDir } as FullConfig, { allTests: () => [spec] } as unknown as Suite);
  reporter.onTestBegin(spec, fakeResult(0, "passed"));
  reporter.onTestEnd(spec, fakeResult(0, "passed"));
  await reporter.onEnd();
  const { readFile, readdir } = await import("node:fs/promises");
  const read = async (prefix: string) => JSON.parse(await readFile(path.join(sets, (await readdir(sets)).find((n) => n.startsWith(`${prefix}-`))!), "utf8"));
  const { identityKey, inventoryOf } = await import("../src/three-sets");
  const listed = inventoryOf(
    { config: {}, suites: [{ title: "shop.spec.ts", file: "shop.spec.ts", suites: [{ title: "", file: "shop.spec.ts", specs: [{ title: "checkout works", file: "shop.spec.ts", line: 2, tests: [{ projectName: "chromium" }] } as never] }] }] },
    "e2e",
  );
  assert.deepEqual((await read("effective")).map(identityKey), listed.map(identityKey));
  assert.deepEqual((await read("terminals")).map(identityKey), listed.map(identityKey));
  assert.deepEqual(sent, ["run_start", "test_start", "test_end", "run_end"], "the plan key still finds its run");
});

test("the plan key joins project, path and title path with NUL, and reporter.ts holds no literal NUL byte (git reads it as text)", async () => {
  const { planKey } = await import("../src/reporter");
  assert.equal(planKey({ pwProject: "chromium", path: "e2e/a.spec.ts", titlePath: "a › b" }), "chromium\u0000e2e/a.spec.ts\u0000a › b");
  const { readFile } = await import("node:fs/promises");
  assert.equal((await readFile(path.join(__dirname, "../src/reporter.ts"))).includes(0), false);
});

// Fable B2: an attempt Peeps didn't plan (a setup project, an unmatched or run-time test) still
// gets its window, so whatever it leaves running is checked; recording reads planned runs only.
test("with evidence on, an attempt Peeps didn't plan still leaves its window record, marked unplanned", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "peeps-reporter-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const evidence = path.join(dir, "evidence");
  const { mkdir, readdir, readFile } = await import("node:fs/promises");
  await mkdir(evidence);
  const plan: PlanFile = {
    peepsUrl: "https://peeps.test",
    rootDir: "e2e",
    runs: [{ runId: "run-1", path: "e2e/other.spec.ts", titlePath: "something else", pwProject: "chromium", credential: { exp: 1, sig: "s" } }],
    evidence: { dir: evidence },
  };
  const planFile = path.join(dir, "plan.json");
  await writeFile(planFile, JSON.stringify(plan));
  process.env.PEEPS_PLAN_FILE = planFile;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    delete process.env.PEEPS_PLAN_FILE;
  });
  const reporter = new PeepsCiReporter();
  const rootDir = path.join(dir, "e2e");
  reporter.onBegin({ rootDir } as FullConfig, {} as Suite);
  const spec = { ...fakeTest(rootDir, 0), id: "unplanned-1" } as unknown as TestCase;
  reporter.onTestBegin(spec, fakeResult(0, "passed"));
  reporter.onTestEnd(spec, fakeResult(0, "passed"));
  await reporter.onEnd();
  const files = (await readdir(evidence)).filter((f) => f.startsWith("att-"));
  assert.equal(files.length, 1);
  const record = JSON.parse(await readFile(path.join(evidence, files[0]!), "utf8"));
  assert.deepEqual([record.testId, record.runId, record.unplanned, record.parallelIndex], ["unplanned-1", "", true, 0]);
  assert.ok(typeof record.workerStartMs === "number" && typeof record.workerEndMs === "number");
});

test("a test Playwright skipped before it started (no fixture, no body, duration 0) made no request: its HAR is whole and empty; one skipped part way is still incomplete (A4 acceptance: lab.spec.ts:443)", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "peeps-reporter-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const evidence = path.join(dir, "evidence");
  const { mkdir, readdir, readFile } = await import("node:fs/promises");
  await mkdir(evidence);
  const plan: PlanFile = {
    peepsUrl: "https://peeps.test",
    rootDir: "e2e",
    runs: [{ runId: "run-1", path: "e2e/shop.spec.ts", titlePath: "checkout works", pwProject: "chromium", credential: { exp: 1, sig: "s" } }],
    evidence: { dir: evidence, physical: true },
  };
  const planFile = path.join(dir, "plan.json");
  await writeFile(planFile, JSON.stringify(plan));
  process.env.PEEPS_PLAN_FILE = planFile;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    delete process.env.PEEPS_PLAN_FILE;
  });
  const reporter = new PeepsCiReporter();
  const rootDir = path.join(dir, "e2e");
  reporter.onBegin({ rootDir } as FullConfig, {} as Suite);
  const spec = { ...fakeTest(rootDir, 1), id: "skipped-1" } as unknown as TestCase;
  reporter.onTestBegin(spec);
  reporter.onTestEnd(spec, { ...fakeResult(0, "skipped"), duration: 0 } as TestResult);
  reporter.onTestBegin(spec);
  reporter.onTestEnd(spec, { ...fakeResult(1, "skipped"), duration: 40 } as TestResult);
  await reporter.onEnd();
  const records = await Promise.all((await readdir(evidence)).filter((f) => f.startsWith("att-")).map(async (f) => JSON.parse(await readFile(path.join(evidence, f), "utf8"))));
  const byRetry = new Map(records.map((r) => [r.retry, r.har]));
  // The physical capture is whole and empty; v2's footprint fields stay what they are (review Fable B11, B12).
  assert.deepEqual(byRetry.get(0), { paths: [], complete: false, requests: [], captured: true });
  assert.notEqual(byRetry.get(1)?.captured, true);
});

test("Fable B12: at writer 2 (no physical evidence) a test skipped before it started keeps today's record exactly; physical evidence alone marks it captured", async (t) => {
  const recordFor = async (physical: boolean) => {
    const dir = await mkdtemp(path.join(tmpdir(), "peeps-reporter-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const evidence = path.join(dir, "evidence");
    const { mkdir, readdir, readFile } = await import("node:fs/promises");
    await mkdir(evidence);
    const plan: PlanFile = {
      peepsUrl: "https://peeps.test",
      rootDir: "e2e",
      runs: [{ runId: "run-1", path: "e2e/shop.spec.ts", titlePath: "checkout works", pwProject: "chromium", credential: { exp: 1, sig: "s" } }],
      footprints: { origins: [], hiddenRequests: [] },
      evidence: { dir: evidence, ...(physical ? { physical: true } : {}) },
    };
    const planFile = path.join(dir, "plan.json");
    await writeFile(planFile, JSON.stringify(plan));
    process.env.PEEPS_PLAN_FILE = planFile;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    try {
      const reporter = new PeepsCiReporter();
      const rootDir = path.join(dir, "e2e");
      reporter.onBegin({ rootDir } as FullConfig, {} as Suite);
      const spec = { ...fakeTest(rootDir, 0), id: "skipped-2" } as unknown as TestCase;
      reporter.onTestBegin(spec);
      reporter.onTestEnd(spec, { ...fakeResult(0, "skipped"), duration: 0, attachments: [] } as unknown as TestResult);
      await reporter.onEnd();
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.PEEPS_PLAN_FILE;
    }
    const [file] = (await readdir(evidence)).filter((f) => f.startsWith("att-"));
    return JSON.parse(await readFile(path.join(evidence, file!), "utf8")).har;
  };
  // Today's footprint of an attempt with no trace: no paths, not complete.
  assert.deepEqual(await recordFor(false), { paths: [], complete: false });
  assert.deepEqual(await recordFor(true), { paths: [], complete: false, requests: [], captured: true });
});

test("a physical recording prunes forced traces even when Peeps asked for no v2 footprints: a project with trace off keeps none, and the HAR is still read (security review on B11-R)", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "peeps-reporter-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const evidence = path.join(dir, "evidence");
  const { mkdir, readdir, readFile } = await import("node:fs/promises");
  const { existsSync } = await import("node:fs");
  await mkdir(evidence);
  const trace = path.join(dir, "trace.zip");
  await writeFile(trace, "not a zip");
  const plan: PlanFile = {
    peepsUrl: "https://peeps.test",
    rootDir: "e2e",
    runs: [{ runId: "run-1", path: "e2e/shop.spec.ts", titlePath: "checkout works", pwProject: "chromium", credential: { exp: 1, sig: "s" } }],
    evidence: { dir: evidence, physical: true },
  };
  const planFile = path.join(dir, "plan.json");
  await writeFile(planFile, JSON.stringify(plan));
  process.env.PEEPS_PLAN_FILE = planFile;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    delete process.env.PEEPS_PLAN_FILE;
  });
  const reporter = new PeepsCiReporter();
  const rootDir = path.join(dir, "e2e");
  reporter.onBegin({ rootDir } as FullConfig, {} as Suite);
  const spec = { ...fakeTest(rootDir, 0), id: "t-1", parent: { project: () => ({ name: "chromium", use: { baseURL: "https://app.example.com", peepsCustomerTrace: "off" } }) } } as unknown as TestCase;
  const result = { ...fakeResult(0, "passed"), attachments: [{ name: "trace", path: trace, contentType: "application/zip" }] } as unknown as TestResult;
  reporter.onTestBegin(spec);
  reporter.onTestEnd(spec, result);
  await reporter.onEnd();
  assert.deepEqual(result.attachments, []);
  assert.equal(existsSync(trace), false);
  const [file] = (await readdir(evidence)).filter((f) => f.startsWith("att-"));
  assert.ok("captured" in JSON.parse(await readFile(path.join(evidence, file!), "utf8")).har);
});

test("one record per unplanned attempt on a physical recording: A4's physical requests and A11/A7's window together (A12 merge, I3 note 1)", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "peeps-reporter-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const evidence = path.join(dir, "evidence");
  const { mkdir, readdir, readFile } = await import("node:fs/promises");
  await mkdir(evidence);
  const plan: PlanFile = {
    peepsUrl: "https://peeps.test",
    rootDir: "e2e",
    runs: [{ runId: "run-1", path: "e2e/other.spec.ts", titlePath: "something else", pwProject: "chromium", credential: { exp: 1, sig: "s" } }],
    evidence: { dir: evidence, physical: true },
  };
  const planFile = path.join(dir, "plan.json");
  await writeFile(planFile, JSON.stringify(plan));
  process.env.PEEPS_PLAN_FILE = planFile;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    delete process.env.PEEPS_PLAN_FILE;
  });
  const reporter = new PeepsCiReporter();
  const rootDir = path.join(dir, "e2e");
  reporter.onBegin({ rootDir } as FullConfig, {} as Suite);
  const spec = { ...fakeTest(rootDir, 0), id: "unplanned-1" } as unknown as TestCase;
  reporter.onTestBegin(spec, fakeResult(0, "passed"));
  reporter.onTestEnd(spec, fakeResult(0, "passed"));
  await reporter.onEnd();
  const files = (await readdir(evidence)).filter((f) => f.startsWith("att-"));
  assert.equal(files.length, 1, "one writer per attempt");
  const record = JSON.parse(await readFile(path.join(evidence, files[0]!), "utf8"));
  assert.deepEqual([record.runId, record.unplanned, record.status, record.parallelIndex, Math.round(record.workerEndMs - record.workerStartMs)], ["", true, "passed", 0, 12]);
  assert.ok(Array.isArray(record.har?.requests) && typeof record.har.captured === "boolean", JSON.stringify(record.har));
});

// Group C (A12 replay #7–#10): Playwright's duration is time charged to its timeout slots, not wall time, so start + duration can end before the fixture's own requests.
test("an attempt's window ends at the later of start + duration and its last step's end, both on the worker's clock; the slot end is kept beside it", async () => {
  const { windowOf } = await import("../src/reporter");
  const start = new Date(1_000);
  const step = (at: number, duration: number, steps: unknown[] = []) => ({ startTime: new Date(at), duration, steps });
  // After Hooks (fixture teardown) ended at 1_090, past start + duration (1_044).
  const result = { status: "passed", startTime: start, duration: 44.7, parallelIndex: 0, steps: [step(1_000, 30, [step(1_005, 40)]), step(1_040, 50)] };
  const w = windowOf({ repeatEachIndex: 0 }, result as never);
  assert.deepEqual([w.workerStartMs, w.workerEndMs, w.workerSlotEndMs], [1_000, 1_090, 1_044.7]);
  // A child step ending last counts too; a step still open (duration -1) doesn't.
  const nested = windowOf({ repeatEachIndex: 0 }, { ...result, steps: [step(1_000, 10, [step(1_020, 100)]), step(1_200, -1)] } as never);
  assert.equal(nested.workerEndMs, 1_120);
  // No steps: the slot end.
  assert.equal(windowOf({ repeatEachIndex: 0 }, { ...result, steps: [] } as never).workerEndMs, 1_044.7);
});

test("each Playwright process writes its own record of an attempt, named by its pid, and says which recording invocation it was: a setup test that runs in two invocations leaves two records (Fable B1)", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "peeps-reporter-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const evidence = path.join(dir, "evidence");
  const { mkdir, readdir, readFile } = await import("node:fs/promises");
  await mkdir(evidence);
  const plan: PlanFile = { peepsUrl: "https://peeps.test", rootDir: "e2e", runs: [], evidence: { dir: evidence } };
  const planFile = path.join(dir, "plan.json");
  await writeFile(planFile, JSON.stringify(plan));
  process.env.PEEPS_PLAN_FILE = planFile;
  process.env.PEEPS_INVOCATION_INDEX = "2";
  t.after(() => {
    delete process.env.PEEPS_PLAN_FILE;
    delete process.env.PEEPS_INVOCATION_INDEX;
  });
  const reporter = new PeepsCiReporter();
  const rootDir = path.join(dir, "e2e");
  reporter.onBegin({ rootDir } as FullConfig, {} as Suite);
  const spec = { ...fakeTest(rootDir, 0), id: "setup-1" } as unknown as TestCase;
  reporter.onTestBegin(spec, fakeResult(0, "passed"));
  reporter.onTestEnd(spec, fakeResult(0, "passed"));
  await reporter.onEnd();
  const files = (await readdir(evidence)).filter((f) => f.startsWith("att-"));
  assert.equal(files.length, 1);
  assert.match(files[0]!, new RegExp(`^att-[0-9a-f]{16}-0-${process.pid}\\.json$`));
  assert.equal(JSON.parse(await readFile(path.join(evidence, files[0]!), "utf8")).invocation, 2);
});
