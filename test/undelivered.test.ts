/**
 * Peeps can't be reached for a while during a run: every result still arrives, once, before the
 * batch closes, and a Peeps that never comes back costs the job a bounded wait and nothing else.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { executeAppiumAndReport } from "../src/appium";
import { PeepsAppiumReporter, resetForTests } from "../src/appium-reporter";
import { Closing } from "../src/closing";
import { describeError, EventDelivery, type EventBatch } from "../src/delivery";
import { readRunnerEnv, type RunnerEnv } from "../src/env";
import { PeepsClient } from "../src/peeps";
import { executePytestAndReport } from "../src/pytest";
import type { PlanEntry } from "../src/reporter";
import { outagePeeps } from "./support/outage-peeps";

const modules = path.resolve(__dirname, "../node_modules");
const SHA = "0123456789abcdef0123456789abcdef01234567";
/** Longer than a reporter's three tries over three seconds. */
const OUTAGE_MS = 5_000;

function scratch(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "peeps-undelivered-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function network(t: TestContext, options?: Parameters<typeof outagePeeps>[0]) {
  const peeps = await outagePeeps(options);
  t.after(peeps.close);
  return peeps;
}

/** The job's exit code is this process's, so it is put back. */
function keepExitCode(t: TestContext): void {
  const before = process.exitCode;
  t.after(() => void (process.exitCode = before));
  process.exitCode = undefined;
}

function envFor(root: string, peepsUrl: string): RunnerEnv {
  process.env.PEEPS_API_KEY = "test-key";
  return readRunnerEnv({ GITHUB_WORKSPACE: root, GITHUB_SHA: SHA, GITHUB_REF: "refs/heads/x", PEEPS_API_URL: peepsUrl, INPUT_MODE: "report" });
}

function logged(t: TestContext): string[] {
  const lines: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => void lines.push(args.map(String).join(" ")));
  return lines;
}

const batch = (runId: string, at: number, ...types: string[]): EventBatch => ({
  runId,
  credential: { exp: 99, sig: `sig-${runId}` },
  events: types.map((type, i) => ({ type, timestamp: at + i })),
});

const planEntry = (runId: string, file: string, titlePath: string): PlanEntry => ({ runId, path: file, titlePath, pwProject: "", credential: { exp: 99, sig: `sig-${runId}` } });

/** Every run's events arrived exactly once, before the one completion. */
function assertAllOnce(peeps: Awaited<ReturnType<typeof outagePeeps>>, runIds: string[]) {
  assert.ok(peeps.cut.length > 0, "the outage cut something");
  assert.deepEqual([...peeps.endedRuns()].sort(), [...runIds].sort());
  for (const runId of runIds) {
    const types = peeps.posts.filter((p) => p.runId === runId).flatMap((p) => p.events.map((e) => e.type));
    assert.deepEqual(types, ["run_start", "test_start", "test_end", "run_end"], runId);
  }
  assert.equal(peeps.completed.length, 1);
  assert.deepEqual([...peeps.completed[0]!.endedRuns].sort(), [...runIds].sort(), "the batch closed after every result arrived");
}

test("events that can't be delivered are kept for the end of the job, readable by this user only", async (t) => {
  const lines = logged(t);
  const peeps = await network(t);
  const dir = path.join(scratch(t), "undelivered");
  peeps.down();
  const delivery = new EventDelivery(peeps.url, dir);
  const sending = delivery.send(batch("r-1", 1, "test_end", "run_end"));
  assert.equal(delivery.idle, false);
  await sending;
  assert.equal(delivery.idle, true);
  assert.equal(peeps.cut.length, 3);
  const [name] = readdirSync(dir);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, name!), "utf8")), batch("r-1", 1, "test_end", "run_end"));
  assert.equal(statSync(path.join(dir, name!)).mode & 0o777, 0o600);
  // The log says why, not only "fetch failed", and never the credential.
  assert.match(lines.join("\n"), /events for r-1 not delivered yet.*fetch failed \(.+\)/);
  assert.doesNotMatch(lines.join("\n"), /sig-r-1/);
});

test("events in flight when the process must end are kept once", async (t) => {
  logged(t);
  const peeps = await network(t);
  const dir = path.join(scratch(t), "undelivered");
  peeps.down();
  const delivery = new EventDelivery(peeps.url, dir);
  const sending = delivery.send(batch("r-1", 1, "run_end"));
  delivery.keepInFlight("the process is ending");
  assert.equal(delivery.idle, true);
  await sending;
  const [name] = readdirSync(dir);
  assert.equal(readFileSync(path.join(dir, name!), "utf8").trimEnd().split("\n").length, 1);
});

test("once a run's events are kept, its later ones wait behind them: a run_end never overtakes its test_end", async (t) => {
  logged(t);
  const peeps = await network(t);
  const dir = path.join(scratch(t), "undelivered");
  peeps.down();
  const delivery = new EventDelivery(peeps.url, dir);
  await delivery.send(batch("r-1", 1, "test_end"));
  peeps.up();
  await Promise.all([delivery.send(batch("r-1", 2, "run_end")), delivery.send(batch("r-2", 3, "run_end"))]);
  assert.equal(delivery.idle, true);
  // The network is back: another run is delivered, this one waits for the end of the job.
  assert.deepEqual(peeps.posts.map((p) => p.runId), ["r-2"]);
  await new Closing(new PeepsClient(envFor(dir, peeps.url)), { peepsUrl: peeps.url, dir }).complete("b-1", {});
  assert.deepEqual(peeps.posts.filter((p) => p.runId === "r-1").flatMap((p) => p.events.map((e) => e.type)), ["test_end", "run_end"]);
});

test("a run's kept events hold back its later ones from another process too (a WebdriverIO retry's new worker)", async (t) => {
  logged(t);
  const peeps = await network(t);
  const dir = path.join(scratch(t), "undelivered");
  peeps.down();
  await new EventDelivery(peeps.url, dir).send(batch("r-1", 1, "test_end"));
  peeps.up();
  await new EventDelivery(peeps.url, dir).send(batch("r-1", 2, "test_end", "run_end"));
  assert.equal(peeps.posts.length, 0);
  await new Closing(new PeepsClient(envFor(dir, peeps.url)), { peepsUrl: peeps.url, dir }).complete("b-1", {});
  assert.deepEqual(peeps.posts.map((p) => p.events[0]!.timestamp), [1, 2]);
});

test("a run's requests are sent one at a time, in order, through a retry", async (t) => {
  logged(t);
  const peeps = await network(t, { outageMs: 500 });
  const delivery = new EventDelivery(peeps.url, path.join(scratch(t), "undelivered"));
  await Promise.all([delivery.send(batch("r-1", 1, "test_end")), new Promise((r) => setTimeout(r, 600)).then(() => delivery.send(batch("r-1", 2, "run_end")))]);
  assert.deepEqual(peeps.posts.flatMap((p) => p.events.map((e) => e.type)), ["test_end", "run_end"]);
});

test("events Peeps refuses for good are neither tried again nor kept", async (t) => {
  const lines = logged(t);
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => (requests++, new Response("token_expired", { status: 401 })));
  const dir = path.join(scratch(t), "undelivered");
  await new EventDelivery("http://peeps.test", dir).send(batch("r-1", 1, "run_end"));
  assert.equal(requests, 1);
  assert.equal(existsSync(dir), false);
  assert.match(lines.join("\n"), /events for r-1 rejected: 401 token_expired/);
});

test("kept events are sent again before the batch closes, each run's in the order they happened", async (t) => {
  logged(t);
  const peeps = await network(t);
  const dir = scratch(t);
  const line = (b: EventBatch) => `${JSON.stringify(b)}\n`;
  // Two workers' files: the retry's worker sorts before the first attempt's. The last line was cut short.
  writeFileSync(path.join(dir, "events-1.jsonl"), line(batch("r-1", 200, "test_start", "test_end", "run_end")) + line(batch("r-2", 50, "run_end")));
  writeFileSync(path.join(dir, "events-2.jsonl"), line(batch("r-1", 100, "run_start", "test_end")) + '{"runId":"r-3","cred');
  const env = envFor(dir, peeps.url);
  const closing = new Closing(new PeepsClient(env), { peepsUrl: peeps.url, dir });
  await closing.complete("b-1", {});
  await closing.complete("b-2", {});
  assert.deepEqual(peeps.posts.filter((p) => p.runId === "r-1").map((p) => p.events[0]!.timestamp), [100, 200]);
  assert.equal(peeps.posts.length, 3, "sent once, not again for the second batch");
  assert.equal(peeps.posts[0]!.authorization, `Bearer v1.99.sig-${peeps.posts[0]!.runId}`);
  assert.deepEqual(peeps.completed.map((c) => [c.batchId, [...c.endedRuns].sort()]), [["b-1", ["r-1", "r-2"]], ["b-2", ["r-1", "r-2"]]]);
});

test("a Peeps that never comes back holds the job for the budget and no longer", async (t) => {
  const lines = logged(t);
  const peeps = await network(t);
  const dir = scratch(t);
  for (let i = 0; i < 40; i++) writeFileSync(path.join(dir, `events-${i}.jsonl`), `${JSON.stringify(batch(`r-${i}`, 1, "run_end"))}\n`);
  peeps.down();
  const started = Date.now();
  await assert.rejects(new Closing(new PeepsClient(envFor(dir, peeps.url)), { peepsUrl: peeps.url, dir }, 1_000).complete("b-1", {}), /fetch failed/);
  // The resend's own five seconds at least, then one try at closing.
  assert.ok(Date.now() - started < 8_000, `${Date.now() - started} ms`);
  assert.match(lines.join("\n"), /the results of 40 run\(s\) did not reach Peeps/);
});

test("closing a batch waits out an outage, and gives up at once on a refusal", async (t) => {
  logged(t);
  const answers = [503, 200, 404];
  const seen: number[] = [];
  t.mock.method(globalThis, "fetch", async () => {
    if (seen.length === 0) {
      seen.push(0);
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });
    }
    const status = answers.shift()!;
    seen.push(status);
    return new Response("{}", { status });
  });
  const closing = new Closing(new PeepsClient(envFor("/w", "http://127.0.0.1:9")));
  await closing.complete("b-1", {});
  assert.deepEqual(seen, [0, 503, 200]);
  await assert.rejects(closing.complete("b-1", {}), /404/);
  assert.equal(seen.length, 4);
});

test("a request to close a batch that never gets an answer is given up on and tried again", async (t) => {
  logged(t);
  let tries = 0;
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => {
    if (++tries > 1) return Promise.resolve(new Response("{}"));
    return new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error)));
  });
  // Nothing else is pending while the request hangs: keep the process up.
  const up = setInterval(() => {}, 1000);
  t.after(() => clearInterval(up));
  await new Closing(new PeepsClient(envFor("/w", "http://127.0.0.1:9")), null, 5_000, 200).complete("b-1", {});
  assert.equal(tries, 2);
});

test("an error that is not the network's is not tried again", async (t) => {
  let tries = 0;
  t.mock.method(globalThis, "fetch", async () => {
    tries++;
    throw new TypeError("Invalid URL");
  });
  await assert.rejects(new Closing(new PeepsClient(envFor("/w", "http://127.0.0.1:9"))).complete("b-1", {}), /Invalid URL/);
  assert.equal(tries, 1);
});

test("a network error is logged with its cause", () => {
  const cause = Object.assign(new Error("getaddrinfo ENOTFOUND app.test"), { code: "ENOTFOUND" });
  assert.equal(describeError(new TypeError("fetch failed", { cause })), "TypeError: fetch failed (ENOTFOUND: getaddrinfo ENOTFOUND app.test)");
  // Node's several-address failure has a code and an empty message.
  assert.equal(describeError(new TypeError("fetch failed", { cause: Object.assign(new AggregateError([], ""), { code: "ETIMEDOUT" }) })), "TypeError: fetch failed (ETIMEDOUT)");
  assert.equal(describeError(new Error("plain")), "Error: plain");
});

test("WebdriverIO: every result reaches Peeps when the network drops during the run", async (t) => {
  logged(t);
  keepExitCode(t);
  const peeps = await network(t, { outageMs: OUTAGE_MS });
  const root = scratch(t);
  writeFileSync(path.join(root, "wdio.conf.js"), "exports.config = {};\n");
  const spec = path.join(root, "checkout.spec.ts");
  const runs = ["pays", "refunds", "declines"].map((title) => planEntry(`r-${title}`, "checkout.spec.ts", title));
  const env = envFor(root, peeps.url);
  t.after(() => {
    delete process.env.PEEPS_PLAN_FILE;
    resetForTests();
  });
  await executeAppiumAndReport(env, new PeepsClient(env), {
    configPath: path.join(root, "wdio.conf.js"),
    runs,
    batches: [{ batchId: "b-1", batchNumber: 1 }],
    runner: async (_config, extra) => {
      // What a WebdriverIO worker does with the reporter: feed it, then wait until it is synchronised.
      process.env.PEEPS_PLAN_FILE = extra.PEEPS_PLAN_FILE;
      resetForTests();
      const reporter = new PeepsAppiumReporter({});
      reporter.emit("runner:start", { specs: [spec] });
      for (const { titlePath: title } of runs) {
        reporter.emit("test:start", { title, file: spec });
        reporter.emit("test:pass", { title, file: spec, duration: 5 });
      }
      while (!reporter.isSynchronised) await new Promise((r) => setTimeout(r, 20));
      return 0;
    },
  });
  assert.equal(process.exitCode, undefined);
  assertAllOnce(peeps, runs.map((r) => r.runId));
});

test("WebdriverIO: results lost at different times arrive when the network is still down as the run ends, for 30 seconds", async (t) => {
  logged(t);
  keepExitCode(t);
  const peeps = await network(t);
  const root = scratch(t);
  writeFileSync(path.join(root, "wdio.conf.js"), "exports.config = {};\n");
  const spec = path.join(root, "checkout.spec.ts");
  const runs = ["pays", "refunds", "declines", "ships", "returns", "exchanges"].map((title) => planEntry(`r-${title}`, "checkout.spec.ts", title));
  const env = envFor(root, peeps.url);
  let up: NodeJS.Timeout | undefined;
  t.after(() => {
    clearTimeout(up);
    delete process.env.PEEPS_PLAN_FILE;
    resetForTests();
  });
  let ended = 0;
  let deliveredLive: string[] = [];
  await executeAppiumAndReport(env, new PeepsClient(env), {
    configPath: path.join(root, "wdio.conf.js"),
    runs,
    batches: [{ batchId: "b-1", batchNumber: 1 }],
    runner: async (_config, extra) => {
      process.env.PEEPS_PLAN_FILE = extra.PEEPS_PLAN_FILE;
      resetForTests();
      const reporter = new PeepsAppiumReporter({});
      reporter.emit("runner:start", { specs: [spec] });
      for (const [i, { titlePath: title }] of runs.entries()) {
        // Every other test loses its network for longer than the reporter tries.
        if (i % 2 === 0) peeps.down();
        reporter.emit("test:start", { title, file: spec });
        reporter.emit("test:pass", { title, file: spec, duration: 5 });
        while (!reporter.isSynchronised) await new Promise((r) => setTimeout(r, 20));
        peeps.up();
      }
      deliveredLive = peeps.endedRuns();
      peeps.down();
      up = setTimeout(peeps.up, 30_000);
      ended = Date.now();
      return 0;
    },
  });
  assert.deepEqual(deliveredLive, ["r-refunds", "r-ships", "r-exchanges"]);
  assert.ok(Date.now() - ended >= 29_000, "the end of the job waited the outage out");
  assert.equal(process.exitCode, undefined);
  assertAllOnce(peeps, runs.map((r) => r.runId));
});

test("Playwright: every result reaches Peeps when the network drops during the run", async (t) => {
  const root = scratch(t);
  symlinkSync(modules, path.join(root, "node_modules"), "dir");
  mkdirSync(path.join(root, "tests"));
  writeFileSync(path.join(root, "playwright.config.ts"), 'export default { testDir: "./tests", workers: 1 };\n');
  writeFileSync(path.join(root, "tests/shop.spec.ts"), 'import { test } from "@playwright/test";\nfor (const name of ["pays", "refunds", "declines"]) test(name, async () => {});\n');
  const peeps = await network(t, {
    outageMs: OUTAGE_MS,
    answer: (pathname, body) => {
      if (pathname === "/api/v1/ci/targeted-runs") return { scan: false, protocolVersion: 2, projects: [] };
      if (pathname !== "/api/v1/ci/batches") return {};
      const { tests } = JSON.parse(body) as { tests: Array<{ path: string; titlePath: string; pwProject: string }> };
      return { batches: [{ projectId: "p", batchId: "b-1", batchNumber: 1, unmatched: [], runs: tests.map((v) => ({ ...v, ...planEntry(`r-${v.titlePath}`, v.path, v.titlePath) })) }] };
    },
  });
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:GITHUB_|GITLAB_|CI_|ACTIONS_|INPUT_|PEEPS_)/.test(name)));
  const child = spawn(process.execPath, [path.resolve(__dirname, "../dist/index.js")], {
    cwd: root,
    env: { ...env, CI: "1", GITHUB_WORKSPACE: root, GITHUB_SHA: SHA, GITHUB_REF: "refs/heads/x", GITHUB_EVENT_NAME: "push", RUNNER_TEMP: root, INPUT_MODE: "report", PEEPS_API_URL: peeps.url, PEEPS_API_KEY: "test-key" },
  });
  let output = "";
  child.stdout.on("data", (v: Buffer) => (output += v.toString()));
  child.stderr.on("data", (v: Buffer) => (output += v.toString()));
  const code = await new Promise((resolve) => child.on("close", resolve));
  assert.equal(code, 0, output);
  assert.match(output, /sending the results of 3 run\(s\) again/, output);
  assertAllOnce(peeps, ["r-pays", "r-refunds", "r-declines"]);
});

const python = ["python3", "python"].find((name) => {
  try {
    execFileSync(name, ["-c", "import pytest"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
});

test("pytest: every result reaches Peeps when the network drops during the run", { skip: !python && !process.env.PEEPS_REQUIRE_PYTEST && "pytest not installed" }, async (t) => {
  logged(t);
  keepExitCode(t);
  const peeps = await network(t, { outageMs: OUTAGE_MS });
  const root = scratch(t);
  writeFileSync(path.join(root, "pytest.ini"), "[pytest]\n");
  writeFileSync(path.join(root, "test_shop.py"), "def test_pays(): pass\ndef test_refunds(): pass\ndef test_declines(): pass\n");
  const env = envFor(root, peeps.url);
  const ids = ["test_pays", "test_refunds", "test_declines"];
  await executePytestAndReport(env, new PeepsClient(env), {
    collection: { rootDir: root, playwright: false } as Parameters<typeof executePytestAndReport>[2]["collection"],
    byNodeId: Object.fromEntries(ids.map((id) => [`test_shop.py::${id}`, planEntry(`r-${id}`, "test_shop.py", id)])),
    batches: [{ batchId: "b-1", batchNumber: 1 }],
  });
  assert.equal(process.exitCode, undefined);
  assertAllOnce(peeps, ids.map((id) => `r-${id}`));
});

test("pytest: what is still waiting when the session gives up is kept, whatever the delivery thread is doing", { skip: !python && "no pytest" }, (t) => {
  const root = scratch(t);
  const plan = path.join(root, "plan.json");
  const dir = path.join(root, "undelivered");
  const ids = ["r-1", "r-2", "r-3", "r-4"];
  writeFileSync(plan, JSON.stringify({ peepsUrl: "http://127.0.0.1:9", undeliveredDir: dir, runs: Object.fromEntries(ids.map((runId) => [runId, { runId, credential: { exp: 1, sig: "s" } }])) }));
  // The first request ends just as the session starts keeping; any later one never gets an answer.
  writeFileSync(path.join(root, "drain.py"), `
import sys, threading, time
import peeps_pytest_plugin as plugin
plugin.DELIVERY_DRAIN_SECONDS = 0.3
giving_up, never = threading.Event(), threading.Event()
def post(self, entry, events):
    (giving_up if entry["runId"] == "r-1" else never).wait()
real_keep = plugin._Streamer._keep
def keep(self, *args):
    giving_up.set()
    time.sleep(0.2)
    real_keep(self, *args)
plugin._Streamer._post, plugin._Streamer._keep = post, keep
streamer = plugin._Streamer(sys.argv[1], None)
for run_id in streamer.runs:
    streamer._enqueue(run_id, {"type": "run_end", "timestamp": 1})
streamer.pytest_sessionfinish(None)
`);
  execFileSync(python!, [path.join(root, "drain.py"), plan], { env: { ...process.env, PYTHONPATH: path.resolve(__dirname, "../python") } });
  const kept = readdirSync(dir).flatMap((name) => readFileSync(path.join(dir, name), "utf8").trimEnd().split("\n")).map((line) => (JSON.parse(line) as EventBatch).runId);
  assert.deepEqual(kept.sort(), ids);
});
