/**
 * One run of the repository's Playwright behind a proxy.
 *
 * The repository's own config is used, with a few settings put over it (see
 * `overConfig`). What that covers: every page, every context a test opens and
 * every `request` call, since Playwright takes their proxy from the config.
 *
 * What it does not cover: a test that names a proxy itself, by
 * `test.use({ proxy })` or `browser.newContext({ proxy })`, goes where it says;
 * and a config, a global setup or a spec is Node code, so its own `fetch` or a
 * browser it launches by hand is not behind the proxy either. No config can
 * stop that. Peeps reads a spec for such things before it is run here.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { prepareCaptureConfig } from "../capture-config";
import type { RunnerEnv } from "../env";
import { specFilter } from "../evidence/server/record";
import type { CampaignRunAnswer } from "./edge/wire";
import { runToTheEnd, tailOf, type Ended } from "./processes";

/**
 * Put over the repository's config, in it and in each of its projects, whose
 * own `use` would otherwise win. Its web server is left out: the app is one
 * that already runs. So are its reporters, which may send results somewhere.
 */
const overConfig = (proxy: string, outputDir: string, reporter: string) => `
const behind = (use) => {
  const { proxy, ...launchOptions } = use?.launchOptions ?? {};
  return { ...use, ...(use?.launchOptions && { launchOptions }), proxy: { server: ${JSON.stringify(proxy)} }, ignoreHTTPSErrors: true, trace: "on", screenshot: "off", video: "off" };
};
const once = { outputDir: ${JSON.stringify(outputDir)}, retries: 0, repeatEach: 1 };
withEvidence.use = behind(config.use);
if (Array.isArray(config.projects))
  withEvidence.projects = config.projects.map((project) => ({ ...project, ...once, use: behind(project?.use) }));
Object.assign(withEvidence, once, {
  workers: 1, fullyParallel: false, maxFailures: 0, shard: null, preserveOutput: "always",
  reporter: [["json"], [${JSON.stringify(reporter)}]],
});
delete withEvidence.webServer;
`;

/**
 * Writes a line for each test as it ends, so a run that is cut short still
 * says what it got to. `failedAt` is when the first check or action to fail
 * ended, as Peeps reads it from a trace: one in a hook does not count, nor one
 * inside a block that is tried again.
 */
const REPORTER = (out: string) => `
const fs = require("node:fs");
const put = (line) => fs.appendFileSync(${JSON.stringify(out)}, JSON.stringify(line) + "\\n");
const failedAt = new Map();
module.exports = class {
  printsToStdio() { return true; }
  onBegin(config, suite) { this.suite = suite; }
  onError(error) { put({ error: String(error.message ?? error.value) }); }
  onStepEnd(test, result, step) {
    if (!step.error || !/^(expect|pw:api)$/.test(step.category) || failedAt.has(result)) return;
    for (let up = step.parent; up; up = up.parent) if (/^(hook|expect)$/.test(up.category)) return;
    failedAt.set(result, step.startTime.getTime() + step.duration);
  }
  onTestEnd(test, result) {
    // A spec can still ask for retries itself: only the first try counts.
    if (result.retry > 0) return;
    // As Playwright counts it, for one marked \`test.fail()\` too; one that was skipped showed nothing.
    const passed = result.status === test.expectedStatus && result.status !== "skipped";
    const failure = passed ? null : (result.error?.message ?? result.error?.value ?? "It ended as " + result.status + (test.expectedStatus === "failed" ? ", and it is marked to fail." : "."));
    put({ test: { file: test.location.file, title: test.title, project: test.parent.project()?.name ?? "", passed, failure, failedAt: passed ? null : (failedAt.get(result) ?? null), durationMs: Math.round(result.duration) } });
  }
  onEnd() {
    for (const test of this.suite?.allTests() ?? [])
      if (test.results.length === 0)
        put({ test: { file: test.location.file, title: test.title, project: test.parent.project()?.name ?? "", passed: false, failure: "It did not run.", failedAt: null, durationMs: 0 } });
    put({ ended: true });
  }
};
`;

export interface PlaywrightRun {
  /** Files as absolute paths; nothing is masked or cut yet. */
  results: CampaignRunAnswer["results"];
  error: string | null;
  durationMs: number;
  ended: Ended;
}

const plain = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, "");

/** `dir` is a private, empty folder; the run leaves `report.json` and its traces in it. */
export async function runPlaywright(
  env: RunnerEnv,
  input: {
    dir: string;
    /** Absolute, with no link in them. */
    files: string[];
    proxy: string;
    vars: Record<string, string>;
    timeoutMs: number;
    signal: AbortSignal;
  },
): Promise<PlaywrightRun> {
  const at = (name: string) => path.join(input.dir, name);
  await writeFile(at("reporter.cjs"), REPORTER(at("results.jsonl")), { mode: 0o600 });
  const config = await prepareCaptureConfig(env, { last: overConfig(input.proxy, at("test-results"), at("reporter.cjs")) });
  const started = Date.now();
  let ended: Ended;
  try {
    ({ ended } = await runToTheEnd("npx", ["playwright", "test", "--config", config.configPath, ...input.files.map(specFilter)], {
      cwd: env.workingDirectory,
      env: { ...process.env, CI: "1", ...input.vars, PLAYWRIGHT_JSON_OUTPUT_FILE: at("report.json"), PLAYWRIGHT_JSON_OUTPUT_NAME: at("report.json") },
      log: at("playwright.log"),
      timeoutMs: input.timeoutMs,
      signal: input.signal,
    }));
  } finally {
    await config.cleanup();
  }
  const durationMs = Date.now() - started;

  const results: PlaywrightRun["results"] = [];
  const errors: string[] = [];
  let finished = false;
  for (const line of (await readFile(at("results.jsonl"), "utf8").catch(() => "")).split("\n")) {
    let said: { test?: PlaywrightRun["results"][number]; error?: string; ended?: true };
    try {
      said = JSON.parse(line) as typeof said;
    } catch {
      continue; // The last one, cut short.
    }
    if (said.test) results.push({ ...said.test, failure: said.test.failure && plain(said.test.failure) });
    if (said.error !== undefined) errors.push(plain(said.error));
    finished ||= said.ended === true;
  }
  let error: string | null = null;
  if (ended === "out of time") error = `The time ran out after ${Math.round(input.timeoutMs / 1000)} s, so not everything ran.`;
  else if (results.length === 0 || !finished) {
    const said = errors.join("\n") || (await tailOf(at("playwright.log")));
    error = `${results.length === 0 ? "No test ran." : "Playwright stopped before every test had run."} ${said}`.trim();
  }
  return { results, error, durationMs, ended };
}
