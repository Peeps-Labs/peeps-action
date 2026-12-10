/**
 * Agent mode for an Appium suite: `run_tests` through WebdriverIO, and the
 * reporter's local-results mode it reads them from.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  AGENT_PAGE_SOURCE_BYTES,
  AGENT_PAGE_SOURCE_CHARS,
  AGENT_RUN_TESTS_MAX_BYTES,
  fitAnswer,
  mochaGrepFromRegex,
  runAppiumTests,
  type AgentTestResult,
  type WdioRunner,
} from "../src/appium";
import {
  localRunId,
  PeepsAppiumReporter,
  peepsAfterTest,
  resetForTests,
  type AppiumPlanFile,
  type CaptureBrowser,
  type LocalResultsLine,
} from "../src/appium-reporter";
import { readRunnerEnv } from "../src/env";
import { createToolServer } from "../src/tools";

const FIXTURE = path.join(__dirname, "fixtures", "appium");
const MODULES = path.join(__dirname, "..", "node_modules");
const SHA = "0123456789abcdef0123456789abcdef01234567";

function workspace(): { root: string; suite: string } {
  const root = mkdtempSync(path.join(tmpdir(), "peeps-appium-agent-"));
  const suite = path.join(root, "mobile");
  cpSync(FIXTURE, suite, { recursive: true });
  symlinkSync(MODULES, path.join(root, "node_modules"), "dir");
  return { root, suite };
}

function fakeBrowser(over: Partial<CaptureBrowser> = {}): CaptureBrowser {
  return {
    isMobile: true,
    saveScreenshot: async (file: string) => writeFileSync(file, "PNG!"),
    getPageSource: async () => '<?xml version="1.0"?><hierarchy><node text="Sign in"/></hierarchy>',
    getContext: async () => "NATIVE_APP",
    ...over,
  };
}

const LOGIN = (suite: string) => path.join(suite, "test", "specs", "login.spec.ts");

/**
 * What one WebdriverIO worker does with the wrapper config: the reporter
 * sees a passing and a failing test, and the afterTest hook captures the
 * failed one's screen. Driven through the src module (the wrapper loads the
 * same code from dist/).
 */
interface WorkerModule {
  Reporter: new (options: unknown) => { emit(event: string, payload?: Record<string, unknown>): void };
  afterTest: typeof peepsAfterTest;
}

const SRC_WORKER: WorkerModule = { Reporter: PeepsAppiumReporter, afterTest: peepsAfterTest };

async function simulateWorker(spec: string, extra: Record<string, string>, worker = SRC_WORKER, browser = fakeBrowser()): Promise<void> {
  process.env.PEEPS_PLAN_FILE = extra.PEEPS_PLAN_FILE;
  process.env.PEEPS_ARTIFACTS_DIR = extra.PEEPS_ARTIFACTS_DIR;
  resetForTests();
  const reporter = new worker.Reporter({});
  const error = { name: "Error", message: "element (~signIn) still not displayed after 10000ms", stack: "Error: element (~signIn) still not displayed\n    at Context.<anonymous> (login.spec.ts:12:7)" };
  reporter.emit("runner:start", { specs: [spec] });
  reporter.emit("suite:start", { title: "Login", file: spec });
  reporter.emit("test:start", { title: "signs in with a valid account @smoke", file: spec });
  reporter.emit("test:pass", { title: "signs in with a valid account @smoke", file: spec, duration: 900 });
  reporter.emit("suite:start", { title: "Forgot password", file: spec });
  reporter.emit("test:start", { title: "sends a reset link", file: spec });
  (globalThis as { browser?: unknown }).browser = browser;
  await worker.afterTest(
    {},
    { test: { title: "sends a reset link", file: spec, titlePath: () => ["Login", "Forgot password", "sends a reset link"] } },
    { passed: false, error },
  );
  delete (globalThis as { browser?: unknown }).browser;
  reporter.emit("test:fail", { title: "sends a reset link", file: spec, duration: 10_000, error });
  reporter.emit("suite:end", { title: "Forgot password" });
  reporter.emit("suite:end", { title: "Login" });
  reporter.emit("runner:end", {});
  delete process.env.PEEPS_PLAN_FILE;
  delete process.env.PEEPS_ARTIFACTS_DIR;
}

test("the reporter's local mode records every test it sees, keyed by a stable local run id", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "peeps-local-"));
  const plan: AppiumPlanFile = { peepsUrl: "http://unused", workspace: "/w", runs: [], resultsDir: path.join(dir, "results") };
  writeFileSync(path.join(dir, "plan.json"), JSON.stringify(plan));
  mkdirSync(path.join(dir, "evidence"));
  const spec = "/w/mobile/test/specs/login.spec.ts";
  await simulateWorker(spec, { PEEPS_PLAN_FILE: path.join(dir, "plan.json"), PEEPS_ARTIFACTS_DIR: path.join(dir, "evidence") });

  const files = readdirSync(path.join(dir, "results"));
  assert.deepEqual(files, [`events-${process.pid}.jsonl`]);
  const lines = readFileSync(path.join(dir, "results", files[0]!), "utf8").trim().split("\n").map((l) => JSON.parse(l) as LocalResultsLine);
  assert.deepEqual(lines.map((l) => [l.path, l.titlePath]), [
    ["mobile/test/specs/login.spec.ts", "Login › signs in with a valid account @smoke"],
    ["mobile/test/specs/login.spec.ts", "Login › Forgot password › sends a reset link"],
  ]);
  const failedId = localRunId("mobile/test/specs/login.spec.ts", "Login › Forgot password › sends a reset link");
  assert.equal(lines[1]!.runId, failedId);
  assert.match(failedId, /^local-[0-9a-f]{16}$/);
  const end = lines[1]!.events.find((e) => e.type === "test_end")!;
  assert.equal(end.status, "failed");
  assert.deepEqual(end.attachments?.map((a) => a.name), ["screenshot.png", "page-source.xml"]);
  assert.deepEqual(readdirSync(path.join(dir, "evidence", "upload")).sort(), [
    `${failedId}-evidence-page-source.xml.dat`,
    `${failedId}-evidence-screenshot.png`,
  ]);
});

test("the agent's grep reaches mocha as a regex, with line terminators spelled as escapes", () => {
  // The server's titleGrep is already a regex; it passes through unchanged.
  const grep = "(?:^| )Login signs in with a valid account @smoke(?: @[^ ]+)*$";
  assert.equal(mochaGrepFromRegex(grep), grep);
  // mocha builds its RegExp from a `.*` match, which stops at a newline.
  assert.equal(mochaGrepFromRegex("a\nb\r\u2028c\u2029"), "a\\nb\\r\\u2028c\\u2029");
});

test("run_tests on an Appium suite runs wdio on that one spec through the wrapper and returns Playwright's result shape", async () => {
  const { root, suite } = workspace();
  const env = readRunnerEnv({ GITHUB_WORKSPACE: root, GITHUB_SHA: SHA, "INPUT_WORKING-DIRECTORY": "mobile", INPUT_FRAMEWORK: "appium" });
  let seen: { wrapper: string; config: Record<string, unknown> } | undefined;
  const runner: WdioRunner = async (wrapper, extra) => {
    const loaded = (await import(pathToFileURL(wrapper).href)) as { config: Record<string, unknown> };
    seen = { wrapper, config: loaded.config };
    const plan = JSON.parse(readFileSync(extra.PEEPS_PLAN_FILE!, "utf8")) as AppiumPlanFile;
    assert.equal(plan.workspace, root);
    assert.deepEqual(plan.runs, []);
    assert.ok(plan.resultsDir);
    // The reporter and hook as WebdriverIO gets them: dist/appium-reporter.js, through the wrapper.
    const reporters = loaded.config.reporters as unknown[];
    const hooks = loaded.config.afterTest as Array<typeof peepsAfterTest>;
    await simulateWorker(LOGIN(suite), extra, {
      Reporter: reporters[reporters.length - 1] as WorkerModule["Reporter"],
      afterTest: hooks[hooks.length - 1]!,
    });
    return { code: 1, stdout: "[0-0] FAILED in Android - file:///…/login.spec.ts\nSpec Files: 0 passed, 1 failed", stderr: "" };
  };
  const result = await runAppiumTests(env, { file: LOGIN(suite), grep: "(?:^| )Login(?: @[^ ]+)*" }, { runner });

  assert.ok(seen);
  assert.equal(path.dirname(seen.wrapper), suite);
  assert.equal(existsSync(seen.wrapper), false);
  assert.deepEqual(seen.config.specs, [pathToFileURL(LOGIN(suite)).href]);
  assert.deepEqual(seen.config.mochaOpts, { ui: "bdd", timeout: 60_000, grep: "(?:^| )Login(?: @[^ ]+)*", invert: false });

  assert.equal(result.exitCode, 1);
  assert.equal(typeof result.durationMs, "number");
  assert.ok(result.results);
  assert.deepEqual(
    result.results.map((r) => ({ title: r.title, file: r.file, line: r.line, status: r.status })),
    [
      { title: "Login › signs in with a valid account @smoke", file: "mobile/test/specs/login.spec.ts", line: 8, status: "passed" },
      { title: "Login › Forgot password › sends a reset link", file: "mobile/test/specs/login.spec.ts", line: 19, status: "failed" },
    ],
  );
  const failed = result.results[1]!;
  assert.equal(failed.error, "element (~signIn) still not displayed after 10000ms");
  assert.match(failed.errorStack!, /login\.spec\.ts:12:7/);
  assert.deepEqual(failed.evidence?.map((e) => e.name), ["screenshot.png", "page-source.xml"]);
  for (const file of failed.evidence ?? []) {
    assert.ok(path.isAbsolute(file.path) && existsSync(file.path), file.path);
  }
  assert.equal(failed.pageSource, '<?xml version="1.0"?><hierarchy><node text="Sign in"/></hierarchy>');
  assert.equal("evidence" in result.results[0]!, false);
  // The run failed, so the tail of WebdriverIO's output comes back too.
  assert.match(result.stdoutTail ?? "", /1 failed/);
});

test("run_tests on an Appium suite with no grep runs the whole spec, and a wdio that cannot start says why", async () => {
  const { root, suite } = workspace();
  const env = readRunnerEnv({ GITHUB_WORKSPACE: root, "INPUT_WORKING-DIRECTORY": "mobile" });
  let mochaOpts: unknown;
  const result = await runAppiumTests(env, { file: LOGIN(suite) }, {
    runner: async (wrapper) => {
      mochaOpts = ((await import(pathToFileURL(wrapper).href)) as { config: Record<string, unknown> }).config.mochaOpts;
      return { code: 1, stdout: "", stderr: "sh: 1: wdio: not found" };
    },
    redact: (t) => t.replace("wdio", "[redacted]"),
  });
  assert.deepEqual(mochaOpts, { ui: "bdd", timeout: 60_000 });
  assert.deepEqual(result.results, []);
  assert.equal(result.stderr, "sh: 1: [redacted]: not found");
});

test("run_tests dispatches by framework: an Appium repository goes to wdio, not playwright", async () => {
  const { root, suite } = workspace();
  const env = readRunnerEnv({ GITHUB_WORKSPACE: root, "INPUT_WORKING-DIRECTORY": "mobile" });
  let ran: string | undefined;
  const server = createToolServer(env, {
    appiumRunner: async (wrapper) => {
      ran = wrapper;
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  const result = (await server.handlers.run_tests!({ file: "mobile/test/specs/login.spec.ts" })) as { exitCode: number; results: unknown[] };
  assert.ok(ran && /\.peeps-[0-9a-f-]+\.wdio\.conf\.mts$/.test(ran));
  assert.equal(path.dirname(ran), suite);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.results, []);
  // Still jailed to the workspace.
  await assert.rejects(server.handlers.run_tests!({ file: "../elsewhere.spec.ts" }), /escapes the workspace/);
});

test("read_file reads the whole page source a failed Appium test left, and no other path outside the workspace", async () => {
  const { root, suite } = workspace();
  const env = readRunnerEnv({ GITHUB_WORKSPACE: root, "INPUT_WORKING-DIRECTORY": "mobile" });
  // The tab bar comes last in an iOS hierarchy, past the inlined cut.
  // It also holds a Send to CI value, which read_file masks like run_tests' output.
  const tail = '<XCUIElementTypeButton name="nav_bar_plus" label="Open menu"/><XCUIElementTypeStaticText value="s3cr3t-page-value"/></hierarchy>';
  const pageSource = `<?xml version="1.0"?><hierarchy>${'<node text="row"/>'.repeat(7000)}${tail}`;
  const server = createToolServer(env, {
    appiumRunner: async (_wrapper, extra) => {
      await simulateWorker(LOGIN(suite), extra, SRC_WORKER, fakeBrowser({ getPageSource: async () => pageSource }));
      return { code: 1, stdout: "", stderr: "" };
    },
  });
  server.addSecrets(["s3cr3t-page-value"]);
  // A path no run has named yet is jailed like any other.
  await assert.rejects(server.handlers.read_file!({ path: "/etc/hosts" }), /ENOENT/);
  const ran = (await server.handlers.run_tests!({ file: "mobile/test/specs/login.spec.ts" })) as {
    results: Array<{ pageSource?: string; pageSourceTruncated?: boolean; evidence?: Array<{ name: string; path: string }> }>;
  };
  const failed = ran.results[1]!;
  assert.equal(failed.pageSourceTruncated, true);
  assert.equal(failed.pageSource?.includes("nav_bar_plus"), false);
  const pagePath = failed.evidence!.find((e) => e.name === "page-source.xml")!.path;
  assert.ok(!pagePath.startsWith(root), pagePath);
  const read = (await server.handlers.read_file!({ path: pagePath })) as { path: string; content: string };
  assert.equal(read.path, pagePath);
  assert.equal(read.content, pageSource.replace("s3cr3t-page-value", "[redacted]"));
  assert.equal((read as { nextOffset?: number }).nextOffset, undefined);
  // Only the exact path run_tests named: the same file spelled another way is jailed.
  await assert.rejects(server.handlers.read_file!({ path: `${pagePath}/.` }), /ENOENT|ENOTDIR/);
  // The screenshot beside it is not text, and stays out of reach.
  const shot = failed.evidence!.find((e) => e.name === "screenshot.png")!.path;
  await assert.rejects(server.handlers.read_file!({ path: shot }), /ENOENT/);
});

test("run_tests inlines a tablet's whole page source, tab bar included", async () => {
  const { root, suite } = workspace();
  const env = readRunnerEnv({ GITHUB_WORKSPACE: root, "INPUT_WORKING-DIRECTORY": "mobile" });
  // About 90,000 characters, as an iPad's tree runs: past the old 20,000 cut.
  const pageSource = `<?xml version="1.0"?><hierarchy>${'<XCUIElementTypeCell name="row" label="Row" enabled="true" visible="true"/>'.repeat(1200)}<XCUIElementTypeButton name="nav_bar_plus" label="Open menu"/></hierarchy>`;
  assert.ok(pageSource.length > 80_000 && pageSource.length <= AGENT_PAGE_SOURCE_CHARS, String(pageSource.length));
  const server = createToolServer(env, {
    appiumRunner: async (_wrapper, extra) => {
      await simulateWorker(LOGIN(suite), extra, SRC_WORKER, fakeBrowser({ getPageSource: async () => pageSource }));
      return { code: 1, stdout: "", stderr: "" };
    },
  });
  const ran = (await server.handlers.run_tests!({ file: "mobile/test/specs/login.spec.ts" })) as {
    results: Array<{ pageSource?: string; pageSourceTruncated?: boolean }>;
  };
  const failed = ran.results[1]!;
  assert.equal(failed.pageSource, pageSource);
  assert.equal(failed.pageSourceTruncated, undefined);
});

test("run_tests keeps its inlined page source within the byte budget as JSON, and never cuts a secret in half", async () => {
  const { root, suite } = workspace();
  const env = readRunnerEnv({ GITHUB_WORKSPACE: root, "INPUT_WORKING-DIRECTORY": "mobile" });
  // A control character costs six bytes as JSON: 100,000 of them would be 600 KB.
  // 43,689 of them and the quotes leave 8 bytes of the budget: a cut before
  // redacting would keep "s3cr3t-s", which the redactor no longer knows.
  const secret = "s3cr3t-straddling-value";
  const pageSource = `${"\u0007".repeat(43_689)}${secret}${"\u0007".repeat(60_000)}`;
  const server = createToolServer(env, {
    appiumRunner: async (_wrapper, extra) => {
      await simulateWorker(LOGIN(suite), extra, SRC_WORKER, fakeBrowser({ getPageSource: async () => pageSource }));
      return { code: 1, stdout: "", stderr: "" };
    },
  });
  server.addSecrets([secret]);
  const ran = (await server.handlers.run_tests!({ file: "mobile/test/specs/login.spec.ts" })) as {
    results: Array<{ pageSource?: string; pageSourceTruncated?: boolean }>;
  };
  const failed = ran.results[1]!;
  assert.equal(failed.pageSourceTruncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(failed.pageSource)) <= AGENT_PAGE_SOURCE_BYTES);
  assert.ok(failed.pageSource!.length > 40_000, String(failed.pageSource!.length));
  assert.equal(failed.pageSource!.includes("s3c"), false);
  assert.ok(Buffer.byteLength(JSON.stringify(ran)) < 512 * 1024);
});

test("an Appium answer past what Peeps takes drops page sources, then error stacks, latest first", () => {
  // Twenty failures with control-character errors (six bytes each as JSON) and
  // three big page sources: about 1 MB before it is fitted.
  const results: AgentTestResult[] = Array.from({ length: 20 }, (_, i) => ({
    title: `test ${i}`,
    file: "test/specs/login.spec.ts",
    line: 1,
    status: "failed",
    error: "\u0007".repeat(2000),
    errorStack: "\u0007".repeat(4000),
    ...(i < 3 ? { pageSource: "<a/>".repeat(21_000) } : {}),
  }));
  const fitted = fitAnswer({ exitCode: 1, durationMs: 1, results, stderr: "" });
  assert.ok(Buffer.byteLength(JSON.stringify(fitted)) <= AGENT_RUN_TESTS_MAX_BYTES);
  const out = fitted.results!;
  assert.equal(out.length, 20);
  for (const r of out.slice(0, 3)) {
    assert.equal(r.pageSource, undefined);
    assert.equal(r.pageSourceTruncated, true);
  }
  assert.ok(out[0]!.errorStack, "the earliest failure keeps its stack");
  assert.equal(out[19]!.errorStack, undefined);
  assert.equal(out[19]!.errorStackOmitted, true);
  assert.ok(out.every((r) => r.error));
});

test("an Appium answer that fits is left as it is", () => {
  const results: AgentTestResult[] = [
    { title: "t", file: "f", line: 1, status: "failed", error: "e", errorStack: "s", pageSource: "<a/>" },
  ];
  const outcome = { exitCode: 1, durationMs: 1, results, stderr: "" };
  assert.deepEqual(fitAnswer(structuredClone(outcome)), outcome);
});

test("read_file returns a page source too big for one answer in parts that each fit and join back whole", async () => {
  const { root, suite } = workspace();
  const env = readRunnerEnv({ GITHUB_WORKSPACE: root, "INPUT_WORKING-DIRECTORY": "mobile" });
  // About 1 MB of XML whose quotes cost two bytes each as JSON, with an
  // emoji (a surrogate pair) a part must never cut in half.
  const pageSource = `<hierarchy>${'<node text="row 😀" label="a&quot;b"/>'.repeat(25000)}<XCUIElementTypeButton name="nav_bar_plus"/></hierarchy>`;
  const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  const server = createToolServer(env, {
    appiumRunner: async (_wrapper, extra) => {
      await simulateWorker(LOGIN(suite), extra, SRC_WORKER, fakeBrowser({ getPageSource: async () => pageSource }));
      return { code: 1, stdout: "", stderr: "" };
    },
  });
  const ran = (await server.handlers.run_tests!({ file: "mobile/test/specs/login.spec.ts" })) as {
    results: Array<{ evidence?: Array<{ name: string; path: string }> }>;
  };
  const pagePath = ran.results[1]!.evidence!.find((e) => e.name === "page-source.xml")!.path;
  let joined = "";
  let offset: number | undefined = 0;
  let parts = 0;
  while (offset !== undefined) {
    const part = (await server.handlers.read_file!({ path: pagePath, offset })) as { content: string; offset: number; totalChars: number; nextOffset?: number };
    assert.ok(Buffer.byteLength(JSON.stringify(part)) < 512 * 1024, `part ${parts} too big`);
    assert.equal(part.offset, offset);
    assert.equal(part.totalChars, pageSource.length);
    assert.ok(!loneSurrogate.test(part.content), `part ${parts} splits a surrogate pair`);
    joined += part.content;
    offset = part.nextOffset;
    parts += 1;
  }
  assert.ok(parts > 1, `${parts} part(s)`);
  assert.equal(joined, pageSource);
  await assert.rejects(server.handlers.read_file!({ path: pagePath, offset: pageSource.length + 1 }), /past the end/);
  await assert.rejects(server.handlers.read_file!({ path: pagePath, offset: -1 }), /whole number/);
  await assert.rejects(server.handlers.read_file!({ path: "mobile/test/specs/login.spec.ts", offset: 10 }), /only for a page-source/);
});

test("run_tests gives an Appium run the session's Peeps environment, under the plan file it needs", async () => {
  const { root } = workspace();
  const env = readRunnerEnv({ GITHUB_WORKSPACE: root, "INPUT_WORKING-DIRECTORY": "mobile" });
  let extra: Record<string, string> | undefined;
  const server = createToolServer(env, {
    appiumRunner: async (_wrapper, extraEnv) => {
      extra = extraEnv;
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  server.setTestEnv({ PEEPS_ENVIRONMENT: "staging", PEEPS_BASE_URL: "https://staging.example.com" });
  await server.handlers.run_tests!({ file: "mobile/test/specs/login.spec.ts" });
  assert.equal(extra?.PEEPS_ENVIRONMENT, "staging");
  assert.equal(extra?.PEEPS_BASE_URL, "https://staging.example.com");
  assert.ok(extra?.PEEPS_PLAN_FILE && extra.PEEPS_ARTIFACTS_DIR);
  // Never written to the action's own environment (the redactor reads it).
  assert.notEqual(process.env.PEEPS_BASE_URL, "https://staging.example.com");
});
