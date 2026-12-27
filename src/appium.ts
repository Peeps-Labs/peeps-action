/**
 * The Appium path of every mode that runs tests: Appium tests driven by
 * WebdriverIO (v9) with mocha, config `wdio.conf.ts` (or .js/.mjs/.cjs).
 *
 * The pytest path's shape, with WebdriverIO's pieces in pytest's places:
 *
 *   inventory  WebdriverIO has no `--list`. `dist/appium-collect.mjs` loads
 *              the spec files WebdriverIO's own ConfigParser names into mocha
 *              (no device session, no hook, no test body) and walks the suite
 *              tree; that goes to `POST /api/v1/ci/inventory` as the
 *              Playwright list shape, `framework: "appium"`, so identity is
 *              `(path, titlePath)` exactly as for Playwright.
 *   report     collect, ask Peeps for a plan, run `wdio` through a wrapper
 *              config that adds the Peeps reporter (`dist/appium-reporter.js`)
 *              and an `afterTest` hook, and upload each failed test's
 *              screenshot and page source.
 *   run        the same, narrowed to the planned spec files, a mocha grep
 *              over the planned titles, and a mocha root hook that skips any
 *              test whose (spec file, title path) is not planned.
 */

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, unlinkSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { AppiumCollection, CapabilitiesRead } from "./appium-collect";
import {
  identityKey,
  repoRelative,
  TITLE_PATH_SEPARATOR,
  type AppiumPlanFile,
  type LocalResultsLine,
  type PeepsWdioOptions,
} from "./appium-reporter";
import { Closing } from "./closing";
import { describeError } from "./delivery";
import type { RunnerEnv } from "./env";
import { type PlanEnvironment, planEnvironmentVariables } from "./environment";
import { gitBlobSha, type PlaywrightList, type PlaywrightSuite } from "./inventory";
import { jsonBytes, jsonFitLength } from "./json-fit";
import { answeredNarrowed, isNarrowed } from "./narrow";
import { maskedCopy } from "./mask-artifacts";
import type { PeepsClient } from "./peeps";
import { requestPlan } from "./plan";
import { stagedEvidence, uploadEvidence, WDIO_CONFIG } from "./pytest";
import { announceFieldsOf, negotiateTargetedRuns } from "./reach/preflight";
import { completeBatches, plannedTestsOf, type PlannedTest } from "./report";
import type { PlanEntry } from "./reporter";
import { announceIdentity, announceRun, setupCall } from "./setup-calls";

/** Bundled beside dist/index.js; resolved the same way from src/ (tests) and dist/. */
export const COLLECTOR = path.join(__dirname, "..", "dist", "appium-collect.mjs");
export const APPIUM_REPORTER = path.join(__dirname, "..", "dist", "appium-reporter.js");

const DEFAULT_CONFIGS = ["ts", "mts", "js", "mjs", "cjs", "cts"].map((ext) => `wdio.conf.${ext}`);

/** Collection imports the customer's specs; one that hangs at import must not hold the job. */
const COLLECT_TIMEOUT_MS = 10 * 60 * 1000;
/** The capabilities `wdio run` would open its first session with (`--capabilities`). */
export async function readAppiumCapabilities(
  env: RunnerEnv,
  configPath = wdioConfigPath(env),
  extraEnv: Record<string, string> = {},
): Promise<CapabilitiesRead> {
  const read = await runCollector<CapabilitiesRead>(env, ["--capabilities", configPath], "reading the WebdriverIO capabilities", extraEnv);
  for (const note of read.notes) console.log(`[peeps] ${note}`);
  return read;
}

/** Files larger than this are skipped with a note, as the other paths do. */
const MAX_UPLOAD_BYTES = 128 * 1024 * 1024;

/**
 * The WebdriverIO config this job runs, absolute: the `config` input, else
 * `wdio.conf.<ext>` in the working directory, else its only `wdio.*.conf.*`.
 */
export function wdioConfigPath(env: RunnerEnv): string {
  if (env.configPath) return path.resolve(env.workingDirectory, env.configPath);
  for (const name of DEFAULT_CONFIGS) {
    const candidate = path.join(env.workingDirectory, name);
    if (existsSync(candidate)) return candidate;
  }
  let names: string[] = [];
  try {
    names = readdirSync(env.workingDirectory).filter((name) => WDIO_CONFIG.test(name)).sort();
  } catch {
    // Reported below.
  }
  if (names.length === 1) return path.join(env.workingDirectory, names[0]!);
  throw new Error(
    names.length > 1
      ? `several WebdriverIO configs in ${env.workingDirectory} (${names.join(", ")}): set \`config\` to the one this job runs`
      : `no wdio.conf.ts (or .js, .mjs, .cjs) in ${env.workingDirectory}: set \`config\` to your WebdriverIO config`,
  );
}

// ---------------------------------------------------------------------------
// Collection
// ---------------------------------------------------------------------------

/**
 * Run `dist/appium-collect.mjs` in its own process, in the working
 * directory, and read the JSON it writes. `what` names it in errors.
 */
async function runCollector<T>(env: RunnerEnv, args: string[], what: string, extraEnv: Record<string, string> = {}): Promise<T> {
  const scratch = await mkdtemp(path.join(process.env.RUNNER_TEMP ?? tmpdir(), "peeps-collect-"));
  const out = path.join(scratch, "collection.json");
  const { code, output } = await new Promise<{ code: number; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [COLLECTOR, ...args, out], {
      cwd: env.workingDirectory,
      env: { ...process.env, CI: "1", ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-20_000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      output += `\n[peeps] ${what} did not finish in ${COLLECT_TIMEOUT_MS / 1000}s`;
      child.kill("SIGKILL");
    }, COLLECT_TIMEOUT_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`could not start the collector: ${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, output });
    });
  });
  if (code !== 0 || !existsSync(out)) {
    throw new Error(`${what} failed (${code}):\n${output.slice(-4000)}`);
  }
  return JSON.parse(await readFile(out, "utf8")) as T;
}

/** What the suite holds, from `dist/appium-collect.mjs` in its own process. */
export async function collectAppium(env: RunnerEnv, configPath = wdioConfigPath(env)): Promise<AppiumCollection> {
  const collection = await runCollector<AppiumCollection>(env, [configPath], "collecting the WebdriverIO suite");
  for (const note of collection.notes) console.log(`[peeps] ${note}`);
  for (const error of collection.errors) {
    console.log(`[peeps] collection error in ${error.file}:\n${error.message}`);
  }
  return collection;
}

/** `abs` relative to the repository root ("" for the root itself); throws outside it. */
function repoPath(env: RunnerEnv, abs: string): string {
  if (path.resolve(abs) === path.resolve(env.workspace)) return "";
  const rel = repoRelative(env.workspace, abs);
  if (rel === null) throw new Error(`${abs} is outside the repository (${env.workspace})`);
  return rel;
}

/**
 * The repo-relative directory the inventory's paths are relative to: the
 * WebdriverIO rootDir, or the nearest directory above it that holds every
 * spec file (a `specs: ["../shared/**"]` reaches outside it). It is also how
 * far the list proves deletions, so it is never wider than it must be.
 */
export function appiumRootDir(env: RunnerEnv, collection: AppiumCollection): string {
  let root = repoPath(env, collection.rootDir);
  const files = collection.specs.map((file) => repoPath(env, file));
  const holds = (file: string) => root === "" || file.startsWith(`${root}/`);
  while (!files.every(holds)) {
    const parent = path.posix.dirname(root);
    root = parent === "." ? "" : parent;
  }
  return root || ".";
}

/** Playwright's rule: `@word` tokens in any title, without the `@`. */
export function tagsOf(titles: string[]): string[] {
  const tags = new Set<string>();
  for (const title of titles) for (const match of title.matchAll(/(?:^|\s)@([^\s@]+)/g)) tags.add(match[1]!);
  return [...tags];
}

/**
 * The 1-based line a test is declared on, found from its titles as string
 * literals, each searched after the last: mocha records no line. 1 (the
 * file) when a title is computed rather than written.
 */
export function lineOf(source: string, titles: string[]): number {
  let from = 0;
  let found = -1;
  for (const title of titles) {
    let best = -1;
    for (const quote of ["'", '"', "`"]) {
      const index = source.indexOf(`${quote}${title}${quote}`, from);
      if (index !== -1 && (best === -1 || index < best)) best = index;
    }
    if (best === -1) return found === -1 ? 1 : source.slice(0, found).split("\n").length;
    found = best;
    from = best + 1;
  }
  return found === -1 ? 1 : source.slice(0, found).split("\n").length;
}

interface Built {
  rootDir: string;
  list: PlaywrightList;
  files: Array<{ path: string; blobSha: string; content: string }>;
  collectionErrors: string[];
}

/**
 * The collection as Playwright's `--list --reporter=json` would have it:
 * one suite per spec file (titled by its path relative to `rootDir`), a
 * nested suite per `describe`, a spec per `it`. Peeps reads it exactly as a
 * Playwright list, so every test's identity is the repo-relative file and
 * the describe chain plus title joined with ` › `.
 */
export async function buildAppiumList(env: RunnerEnv, collection: AppiumCollection): Promise<Built> {
  const rootDir = appiumRootDir(env, collection);
  const prefix = rootDir === "." ? "" : `${rootDir}/`;
  const relativeToRoot = (abs: string) => repoPath(env, abs).slice(prefix.length);
  const sources = new Map<string, string>();
  const files: Built["files"] = [];
  const fileSuites = new Map<string, PlaywrightSuite>();
  for (const test of collection.tests) {
    const file = relativeToRoot(test.file);
    let source = sources.get(test.file);
    if (source === undefined) {
      const bytes = await readFile(test.file);
      source = bytes.toString("utf8");
      sources.set(test.file, source);
      files.push({ path: prefix + file, blobSha: gitBlobSha(bytes), content: source });
    }
    let suite = fileSuites.get(file);
    if (!suite) {
      suite = { title: file, file, line: 0, specs: [], suites: [] };
      fileSuites.set(file, suite);
    }
    const describes = test.titlePath.slice(0, -1);
    for (let depth = 0; depth < describes.length; depth++) {
      const title = describes[depth]!;
      let child: PlaywrightSuite | undefined = suite.suites!.find((s) => s.title === title);
      if (!child) {
        child = { title, file, line: lineOf(source, describes.slice(0, depth + 1)), specs: [], suites: [] };
        suite.suites!.push(child);
      }
      suite = child;
    }
    suite.specs!.push({
      title: test.titlePath[test.titlePath.length - 1] ?? "",
      file,
      line: lineOf(source, test.titlePath),
      tags: tagsOf(test.titlePath),
    });
  }
  const sorted = [...fileSuites.keys()].sort();
  return {
    rootDir,
    list: {
      config: { rootDir: path.join(env.workspace, rootDir === "." ? "" : rootDir), projects: [] },
      suites: sorted.map((file) => fileSuites.get(file)!),
    },
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
    collectionErrors: collection.errors.map((error) => relativeToRoot(error.file)),
  };
}

// ---------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------

/** The body of `POST /api/v1/ci/inventory` for an Appium suite. */
export async function buildAppiumInventoryRequest(env: RunnerEnv, collection: AppiumCollection) {
  if (!env.sha) throw new Error("The commit sha is not set (GITHUB_SHA / CI_COMMIT_SHA, or PEEPS_SHA on Peeps runners)");
  const built = await buildAppiumList(env, collection);
  return {
    sha: env.sha,
    framework: "appium" as const,
    rootDir: built.rootDir,
    list: built.list,
    // Spec files that did not load (relative to rootDir, as the list's
    // files are): present, but unread, so their tests' absence from the list
    // is not their deletion.
    collectionErrors: built.collectionErrors,
    files: built.files,
  };
}

export async function runAppiumInventory(env: RunnerEnv, peeps: PeepsClient): Promise<void> {
  const collection = await collectAppium(env);
  const request = await buildAppiumInventoryRequest(env, collection);
  console.log(
    `[peeps] inventory: ${collection.tests.length} WebdriverIO tests in ${request.files.length} spec files at ${request.sha.slice(0, 7)}`,
  );
  const result = await setupCall<{ results: unknown[] }>(peeps, "/api/v1/ci/inventory", request);
  console.log(`[peeps] inventory accepted: ${JSON.stringify(result.results)}`);
}

interface BatchResponse {
  batches: Array<{
    batchId: string;
    batchNumber: number;
    runs: PlanEntry[];
    unmatched: PlannedTest[];
    /** Peeps cut this batch to the pull request's smoke tests; absent otherwise. */
    narrowed?: boolean;
    /** The project's "Record video" is on; absent from an older Peeps. */
    recordVideo?: boolean;
  }>;
  failures?: unknown[];
}

/** The runs of the batches whose project asked for video. */
export function recordVideoRunIdsOf(batches: Array<{ recordVideo?: boolean; runs: PlanEntry[] }>): string[] {
  return batches.filter((b) => b.recordVideo === true).flatMap((b) => b.runs.map((r) => r.runId));
}

/** Whether `ffmpeg` and `ffprobe` run here: recording on iOS, long Android recordings and frames need both. */
export async function ffmpegAvailable(pathEnv = process.env.PATH ?? ""): Promise<boolean> {
  const runs = (bin: string) =>
    new Promise<boolean>((resolve) => {
      execFile(bin, ["-version"], { timeout: 10_000, env: { ...process.env, PATH: pathEnv } }, (error) => resolve(!error));
    });
  return (await runs("ffmpeg")) && (await runs("ffprobe"));
}

/**
 * The shell command that installs ffmpeg (with ffprobe) on this runner, or
 * null where there is none to try. `sudo -n` fails at once instead of asking
 * for a password a CI job cannot type.
 */
export function ffmpegInstallCommand(platform: NodeJS.Platform = process.platform): string | null {
  if (platform === "linux") {
    return "sudo -n apt-get update -qq && sudo -n apt-get install -y -qq --no-install-recommends ffmpeg";
  }
  if (platform === "darwin") return "HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 brew install ffmpeg";
  return null;
}

/** At most this long installing ffmpeg; past it the job goes on without it. */
const FFMPEG_INSTALL_TIMEOUT_MS = 10 * 60 * 1000;

function installFfmpeg(): Promise<void> {
  const command = ffmpegInstallCommand();
  if (!command) return Promise.reject(new Error(`no installer for ${process.platform}`));
  return new Promise((resolve, reject) => {
    execFile("bash", ["-c", command], { timeout: FFMPEG_INSTALL_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (error, _out, err) =>
      error ? reject(new Error(err.trim().split("\n").pop() || error.message)) : resolve(),
    );
  });
}

/**
 * Whether ffmpeg is here, installing it first when it is missing. Only a job
 * that records video calls this, so a job with Record video off never pays
 * for the install. Best effort: a failed install is logged and the job goes
 * on, recording what it can without ffmpeg.
 */
export async function ensureFfmpeg(
  deps: { available: () => Promise<boolean>; install: () => Promise<void> } = {
    available: () => ffmpegAvailable(),
    install: installFfmpeg,
  },
): Promise<boolean> {
  if (await deps.available()) return true;
  console.log("[peeps] Record video: ffmpeg is not on this runner; installing it");
  try {
    await deps.install();
  } catch (error) {
    console.log(`[peeps] Record video: could not install ffmpeg (${error instanceof Error ? error.message : String(error)})`);
    return false;
  }
  return deps.available();
}

/** `report`: run this workflow's suite, or what Peeps narrowed it to, and report every planned test. */
export async function runAppiumReport(
  env: RunnerEnv,
  peeps: PeepsClient,
  /** For tests: run this instead of `npx wdio run <config>`. */
  runner?: (configPath: string, extraEnv: Record<string, string>) => Promise<number>,
  /** For tests: instead of looking for (and installing) ffmpeg on the runner. */
  ffmpegCheck?: () => Promise<boolean>,
): Promise<void> {
  if (!env.sha) throw new Error("The commit sha is not set (GITHUB_SHA / CI_COMMIT_SHA, or PEEPS_SHA on Peeps runners)");
  const configPath = wdioConfigPath(env);
  const collection = await collectAppium(env, configPath);
  const built = await buildAppiumList(env, collection);
  const tests = plannedTestsOf(built.list, built.rootDir);
  console.log(`[peeps] report: ${tests.length} tests at ${env.sha.slice(0, 7)} (${env.ref ?? "?"})`);
  const response = await announceRun<BatchResponse>(peeps, {
    ...announceIdentity(),
    sha: env.sha,
    jobUrl: env.runUrl,
    baseUrl: process.env.BASE_URL ?? null,
    tests,
    files: built.files,
    ...announceFieldsOf(await negotiateTargetedRuns(env, peeps)),
  });
  const runs = response.batches.flatMap((b) => b.runs);
  const unmatched = response.batches.flatMap((b) => b.unmatched);
  console.log(
    `[peeps] planned ${runs.length} run(s) in ${response.batches.length} batch(es); ${unmatched.length} test(s) unknown to Peeps`,
  );
  for (const u of unmatched.slice(0, 10)) console.log(`[peeps]   unknown: ${u.path} › ${u.titlePath}`);
  const batches = response.batches.map((b) => ({
    batchId: b.batchId,
    batchNumber: b.batchNumber,
    runIds: b.runs.map((r) => r.runId),
  }));
  const recordVideoRunIds = recordVideoRunIdsOf(response.batches);
  if (!answeredNarrowed(response)) {
    await executeAppiumAndReport(env, peeps, { configPath, runs, batches, recordVideoRunIds, ffmpegCheck, runner });
    return;
  }
  const fallBack = (why: string) => {
    console.log(`[peeps] not narrowing, running the full suite: ${why}`);
    return executeAppiumAndReport(env, peeps, { configPath, runs, batches, recordVideoRunIds, ffmpegCheck, runner, ranFullSuite: true });
  };
  if (!isNarrowed(response)) return fallBack("Peeps did not narrow every project's batch");
  // A spec that did not load holds tests nobody could select, so only a full run answers for them.
  if (collection.errors.length > 0) return fallBack(`${collection.errors.length} spec file(s) did not load`);
  // An unmatched test has no run to report to, but it is still attempted.
  const selected = [...runs, ...unmatched];
  if (selected.length === 0) {
    console.log("[peeps] narrowed to 0 test(s) for this pull request");
    // Never start wdio without a selection: with none it runs the whole suite.
    await completeBatches(peeps, batches);
    return;
  }
  // Narrowing replaces the config's grep, which could start a test it excludes.
  if (collection.ownMochaFilter) return fallBack("the WebdriverIO config sets its own Mocha filter");
  const found = specsForRuns(env, collection, selected);
  for (const test of found.unmatched.slice(0, 10)) {
    console.log(`[peeps]   not collected here (or no capability runs its file), not run: ${test.path} › ${test.titlePath}`);
  }
  if (found.matched.length === 0) return fallBack(`none of the ${selected.length} selected test(s) can run at this commit`);
  console.log(`[peeps] narrowed to ${selected.length} test(s) for this pull request`);
  const narrowedRuns = runs.filter((r) => found.matched.includes(r));
  await executeAppiumAndReport(env, peeps, {
    configPath,
    runs: narrowedRuns,
    recordVideoRunIds: recordVideoRunIds.filter((id) => narrowedRuns.some((r) => r.runId === id)),
    ffmpegCheck,
    batches,
    selection: {
      specs: found.specs,
      capabilitySpecs: found.capabilitySpecs,
      grep: exactMochaGrepFor(env, collection, found.matched),
      alsoRun: unmatched.filter((t) => found.matched.includes(t)),
    },
    runner,
  });
}

interface Plan {
  batchId: string;
  batchNumber: number;
  runs: PlanEntry[];
  /** The Peeps environment the run was started in; absent from an older Peeps. */
  environment?: PlanEnvironment | null;
  /** The project's "Record video" is on; absent from an older Peeps. */
  recordVideo?: boolean;
}

/**
 * Peeps' planned runs matched to the spec files collection found, by
 * `(path, titlePath)`. A run with no collected test (renamed or deleted since
 * Peeps planned it), or whose spec file no capability runs, is returned
 * separately; nothing runs for it. `capabilitySpecs`: per capability, in the
 * config's order, the planned spec files among its own (empty: it has none
 * to run), when collection knew each capability's list.
 */
export function specsForRuns<T extends { path: string; titlePath: string }>(
  env: RunnerEnv,
  collection: AppiumCollection,
  runs: T[],
): { specs: string[]; capabilitySpecs?: string[][]; matched: T[]; unmatched: T[] } {
  const fileOf = new Map<string, string>();
  for (const test of collection.tests) {
    const rel = repoRelative(env.workspace, test.file);
    if (rel !== null) fileOf.set(`${rel}\n${test.titlePath.join(TITLE_PATH_SEPARATOR)}`, test.file);
  }
  const perCapability = collection.capabilitySpecs ?? null;
  const scheduled = perCapability ? new Set(perCapability.flat()) : null;
  const specs = new Set<string>();
  const matched: T[] = [];
  const unmatched: T[] = [];
  for (const run of runs) {
    const file = fileOf.get(`${run.path}\n${run.titlePath}`);
    if (file === undefined || (scheduled && !scheduled.has(file))) {
      unmatched.push(run);
      continue;
    }
    specs.add(file);
    matched.push(run);
  }
  const sorted = [...specs].sort();
  if (!perCapability) return { specs: sorted, matched, unmatched };
  return {
    specs: sorted,
    capabilitySpecs: perCapability.map((own) => sorted.filter((file) => own.includes(file))),
    matched,
    unmatched,
  };
}

function escapeRegex(value: string): string {
  return value
    .replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")
    // mocha turns a grep string into a RegExp from a `.*` match, which stops
    // at a line terminator: spell them as escapes.
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * mocha's grep matches a test's full title: its describe titles and its own
 * joined by single spaces, nothing else. Each planned title is anchored at
 * both ends, so a title never matches as part of a longer one.
 */
export function mochaGrepFor(titlePaths: string[]): string {
  return fullTitleGrep(titlePaths.map((t) => t.split(TITLE_PATH_SEPARATOR).join(" ")));
}

function fullTitleGrep(fullTitles: string[]): string {
  return `^(?:${[...new Set(fullTitles)].map(escapeRegex).join("|")})$`;
}

/** A narrowed run's grep, from the collected titles: a joined identity can't say where a title ends. */
function exactMochaGrepFor(env: RunnerEnv, collection: AppiumCollection, matched: Array<{ path: string; titlePath: string }>): string {
  const wanted = new Set(matched.map(identityKey));
  const collected = collection.tests.filter((test) =>
    wanted.has(identityKey({ path: repoRelative(env.workspace, test.file) ?? "", titlePath: test.titlePath.join(TITLE_PATH_SEPARATOR) })),
  );
  return fullTitleGrep(collected.map((test) => test.titlePath.join(" ")));
}

/** `run`: Peeps dispatched this job for one batch; run exactly its tests. */
export async function runAppiumDispatched(env: RunnerEnv, peeps: PeepsClient): Promise<void> {
  if (!env.sessionId) throw new Error("`session-id` is required in run mode (Peeps passes it)");
  const configPath = wdioConfigPath(env);
  const collection = await collectAppium(env, configPath);
  const built = await buildAppiumList(env, collection);
  // Peeps accepts at most 2000 entries in one plan request.
  const plan = await requestPlan<Plan>(peeps, env.sessionId, {
    tests: plannedTestsOf(built.list, built.rootDir).slice(0, 2000),
  });
  if (!plan) return;
  console.log(`[peeps] run: batch ${plan.batchNumber} holds ${plan.runs.length} run(s)`);
  const { specs, capabilitySpecs, matched, unmatched } = specsForRuns(env, collection, plan.runs);
  for (const run of unmatched.slice(0, 10)) {
    console.log(`[peeps]   not collected here (or no capability runs its file), not run: ${run.path} › ${run.titlePath}`);
  }
  if (matched.length === 0) {
    // Never start wdio without a selection: with none it runs the whole suite.
    await new Closing(peeps).complete(plan.batchId, { reportUploaded: false });
    if (plan.runs.length > 0) {
      throw new Error(`none of the ${plan.runs.length} planned test(s) were collected at this commit`);
    }
    return;
  }
  const environment = planEnvironmentVariables(plan.environment, process.env);
  if (environment.log) console.log(environment.log);
  await executeAppiumAndReport(env, peeps, {
    configPath,
    runs: matched,
    recordVideoRunIds: plan.recordVideo === true ? matched.map((r) => r.runId) : [],
    batches: [{ batchId: plan.batchId, batchNumber: plan.batchNumber }],
    selection: { specs, capabilitySpecs, grep: mochaGrepFor(matched.map((r) => r.titlePath)) },
    extraEnv: environment.vars,
  });
}

// ---------------------------------------------------------------------------
// Running WebdriverIO
// ---------------------------------------------------------------------------

/** Whether `name` is installed where Node would find it from `from`. */
function hasPackage(name: string, from: string): boolean {
  for (let dir = from; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, "node_modules", name, "package.json"))) return true;
    if (path.dirname(dir) === dir) return false;
  }
}

// ---------------------------------------------------------------------------
// What a cancelled job must not leave behind
// ---------------------------------------------------------------------------

/** Temporary wrapper configs that exist right now, beside the customer's config. */
const liveWrappers = new Set<string>();
/** WebdriverIO process groups running right now: leader pid → its exit. */
const liveGroups = new Map<number, Promise<void>>();

/**
 * Track a child started with `detached: true` (so it leads its own process
 * group: wdio, its workers, and the Appium service they start), until it
 * exits, so `stopAppiumRuns` can stop the whole group.
 */
export function trackProcessGroup(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  liveGroups.set(
    pid,
    new Promise<void>((resolve) => {
      child.once("exit", () => {
        liveGroups.delete(pid);
        resolve();
      });
    }),
  );
}

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // Gone already.
  }
}

/**
 * On SIGINT/SIGTERM: remove every temporary wrapper config at once (before
 * anything that could be cut short), then SIGTERM each WebdriverIO process
 * group and SIGKILL what is left after `graceMs`. Never throws.
 */
export async function stopAppiumRuns(graceMs = 3000): Promise<void> {
  for (const file of [...liveWrappers]) {
    try {
      unlinkSync(file);
    } catch {
      // Gone already.
    }
    liveWrappers.delete(file);
  }
  const groups = [...liveGroups];
  if (groups.length === 0) return;
  for (const [pid] of groups) killGroup(pid, "SIGTERM");
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.all(groups.map(([, exited]) => exited)),
    new Promise<void>((resolve) => (timer = setTimeout(resolve, graceMs))),
  ]);
  clearTimeout(timer);
  // The leader may be gone while workers it started live on in its group.
  for (const [pid] of groups) killGroup(pid, "SIGKILL");
}

/** `report`/`run`: while WebdriverIO runs, a cancelled job stops it and removes the wrapper, then exits. */
function stopOnSignal(): () => void {
  const onSignal = (signal: NodeJS.Signals) => {
    console.log(`[peeps] ${signal}: stopping WebdriverIO and removing the temporary config`);
    void stopAppiumRuns().finally(() => process.exit(signal === "SIGINT" ? 130 : 143));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  return () => {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  };
}

/**
 * The config WebdriverIO runs: a module beside the customer's (so its
 * relative paths and `rootDir` hold) that imports it and exports
 * `withPeeps(config, options)`. TypeScript configs get an `.mts` wrapper,
 * which WebdriverIO loads with tsx as it would theirs; JavaScript an `.mjs`.
 * Removed by `cleanup`, or by `stopAppiumRuns` on a signal.
 */
export async function writeWrapperConfig(
  configPath: string,
  options: PeepsWdioOptions,
): Promise<{ configPath: string; cleanup: () => Promise<void> }> {
  const ts = /\.[cm]?ts$/.test(configPath);
  const wrapper = path.join(path.dirname(configPath), `.peeps-${randomUUID()}.wdio.conf.${ts ? "mts" : "mjs"}`);
  const source = [
    "// Written by peeps-action for this run and removed after it; never committed.",
    'import { createRequire } from "node:module";',
    `import * as loaded from ${JSON.stringify(pathToFileURL(configPath).href)};`,
    "const require = createRequire(import.meta.url);",
    `const { withPeeps } = require(${JSON.stringify(APPIUM_REPORTER)});`,
    "const base = loaded.config ?? loaded.default?.config;",
    `export const config = withPeeps(base, ${JSON.stringify(options)});`,
    "",
  ].join("\n");
  await writeFile(wrapper, source, { flag: "wx", mode: 0o600 });
  liveWrappers.add(wrapper);
  return {
    configPath: wrapper,
    cleanup: async () => {
      liveWrappers.delete(wrapper);
      await unlink(wrapper).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    },
  };
}

function runWdio(env: RunnerEnv, configPath: string, extraEnv: Record<string, string>): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn("npx", ["wdio", "run", configPath], {
      cwd: env.workingDirectory,
      stdio: "inherit",
      env: { ...process.env, CI: "1", ...extraEnv },
      // Its own process group, so a cancelled job stops it and every worker and service it started.
      detached: true,
    });
    trackProcessGroup(child);
    child.on("error", (error) => {
      console.error(`[peeps] could not start WebdriverIO: ${String(error)}`);
      resolve(1);
    });
    child.on("close", (code) => resolve(code ?? 1));
  });
}

/**
 * Shared tail of `report` and `run`: write the plan, run WebdriverIO through
 * the wrapper config, upload the evidence and JUnit files, close the batches.
 */
export async function executeAppiumAndReport(
  env: RunnerEnv,
  peeps: PeepsClient,
  input: {
    configPath: string;
    runs: PlanEntry[];
    /** `runIds`: the runs a batch holds; omitted with a single batch, which holds every run. */
    batches: Array<{ batchId: string; batchNumber: number; runIds?: string[] }>;
    /** Run mode and a narrowed report: only these spec files (absolute), this mocha grep, and only the planned (file, title path) pairs. */
    selection?: { specs: string[]; capabilitySpecs?: string[][]; grep: string; alsoRun?: AppiumPlanFile["alsoRun"] };
    /** Run mode: the Peeps environment's variables (`environment.ts`). */
    extraEnv?: Record<string, string>;
    /** The runs whose project has "Record video" on. */
    recordVideoRunIds?: string[];
    /** For tests: instead of looking for (and installing) ffmpeg on the runner. */
    ffmpegCheck?: () => Promise<boolean>;
    /** For tests: run this instead of `npx wdio run <config>`. */
    runner?: (configPath: string, extraEnv: Record<string, string>) => Promise<number>;
    /** Peeps answered narrowed, and this run fell back: each batch's `complete` says so. */
    ranFullSuite?: boolean;
  },
): Promise<void> {
  const scratch = await mkdtemp(path.join(process.env.RUNNER_TEMP ?? tmpdir(), "peeps-"));
  const planFile = path.join(scratch, "plan.json");
  const artifactsDir = path.join(scratch, "evidence");
  await mkdir(artifactsDir);
  const undeliveredDir = path.join(scratch, "undelivered");
  const plan: AppiumPlanFile = { peepsUrl: env.peepsUrl, workspace: env.workspace, runs: input.runs, undeliveredDir };
  // Run mode and a narrowed report: the grep matches titles only; the root hook holds it to the planned (file, title path) pairs.
  if (input.selection) plan.onlyPlanned = true;
  if (input.selection?.alsoRun?.length) plan.alsoRun = input.selection.alsoRun;
  if (input.recordVideoRunIds?.length) {
    plan.recordVideoRunIds = input.recordVideoRunIds;
    plan.ffmpeg = await (input.ffmpegCheck ?? (() => ensureFfmpeg()))();
    console.log(
      `[peeps] Record video is on: recording ${input.recordVideoRunIds.length} run(s)` +
        (plan.ffmpeg ? "" : "; ffmpeg is not on this runner, so iOS does not record, Android stops at 3 minutes and no frames are cut"),
    );
  }
  await writeFile(planFile, JSON.stringify(plan), { mode: 0o600 });
  const junitDir = hasPackage("@wdio/junit-reporter", path.dirname(input.configPath)) ? path.join(scratch, "junit") : null;
  const options: PeepsWdioOptions = { junitDir };
  if (input.selection) {
    // As file URLs: WebdriverIO globs a plain path, and `[id].spec.ts` is a glob.
    options.specs = input.selection.specs.map((file) => pathToFileURL(file).href);
    if (input.selection.capabilitySpecs) {
      options.capabilitySpecs = input.selection.capabilitySpecs.map((list) => list.map((file) => pathToFileURL(file).href));
    }
    options.grep = input.selection.grep;
    options.onlyPlanned = true;
  }

  // A run that cannot even start still has its batches closed below, so no
  // planned run is left waiting for a job that is already over.
  let code = 1;
  let wrapper: Awaited<ReturnType<typeof writeWrapperConfig>> | undefined;
  const release = stopOnSignal();
  try {
    wrapper = await writeWrapperConfig(input.configPath, options);
    const extraEnv = { ...input.extraEnv, PEEPS_PLAN_FILE: planFile, PEEPS_ARTIFACTS_DIR: artifactsDir };
    code = await (input.runner ?? ((config, extra) => runWdio(env, config, extra)))(wrapper.configPath, extraEnv);
  } catch (error) {
    console.log(`[peeps] could not run WebdriverIO: ${String(error)}`);
  } finally {
    release();
    await wrapper?.cleanup().catch((error: unknown) => {
      console.warn(`[peeps] could not remove the temporary wdio config: ${String(error)}`);
    });
  }

  const closing = new Closing(peeps, { peepsUrl: env.peepsUrl, dir: undeliveredDir });
  const byRunId = Object.fromEntries(input.runs.map((run) => [run.runId, run]));
  const evidence = await stagedEvidence(await maskedCopy(path.join(artifactsDir, "upload"), env.sharedSecrets), byRunId);
  // The JUnit XML covers the whole run: with several batches (one per Peeps
  // project) each file holds other batches' tests and their failure text, so
  // it is uploaded only when the run is one batch.
  if (junitDir && input.batches.length > 1) {
    console.log(`[peeps] JUnit XML not uploaded: this run spans ${input.batches.length} batches, and it holds every batch's tests`);
  }
  for (const b of input.batches) {
    const mine = evidence.filter((file) => input.batches.length === 1 || (b.runIds ?? []).includes(file.runId));
    if (mine.length > 0) {
      const uploaded = await uploadEvidence(peeps, b.batchId, mine);
      console.log(`[peeps] uploaded ${uploaded} test attachment(s) for batch ${b.batchNumber}`);
    }
    if (junitDir && input.batches.length === 1) await uploadJunit(peeps, b.batchId, await maskedCopy(junitDir, env.sharedSecrets));
    try {
      // No HTML report: the evidence is in the batch's `data/`, named by run.
      await closing.complete(b.batchId, {
        reportUploaded: false,
        ...(input.ranFullSuite ? { ranFullSuite: true } : {}),
      });
    } catch (error) {
      console.log(`[peeps] could not complete batch ${b.batchId}: ${describeError(error)}`);
    }
  }
  console.log(`[peeps] wdio exited with ${code}`);
  if (code !== 0) process.exitCode = code;
}

/** `junit-<cid>.xml` as `data/junit-<cid>.xml.dat`: xml is not a `data/` type. */
export function junitArtifactName(file: string): string {
  return `data/${file.replace(/[^A-Za-z0-9._-]/g, "_")}.dat`;
}

async function uploadJunit(peeps: PeepsClient, batchId: string, junitDir: string): Promise<void> {
  let names: string[];
  try {
    names = (await readdir(junitDir)).filter((name) => name.endsWith(".xml")).sort();
  } catch {
    return;
  }
  let uploaded = 0;
  for (const name of names) {
    const file = path.join(junitDir, name);
    try {
      if ((await stat(file)).size > MAX_UPLOAD_BYTES) continue;
      await peeps.postBytes(
        `/api/v1/ci/batches/${batchId}/artifacts?path=${encodeURIComponent(junitArtifactName(name))}`,
        await readFile(file),
      );
      uploaded += 1;
    } catch (error) {
      console.log(`[peeps] skipped ${name}: ${String(error).slice(0, 200)}`);
    }
  }
  if (uploaded > 0) console.log(`[peeps] uploaded ${uploaded} JUnit file(s)`);
}

// ---------------------------------------------------------------------------
// Agent mode: `run_tests` for an Appium suite
// ---------------------------------------------------------------------------

/** A wdio run whose output is captured, for `run_tests`. */
export type WdioRunner = (
  configPath: string,
  extraEnv: Record<string, string>,
) => Promise<{ code: number; stdout: string; stderr: string }>;

/** One test of a `run_tests` result: Playwright's entry, plus what an Appium failure leaves. */
export interface AgentTestResult {
  /** Describe titles and the test's own, joined with ` › `: the inventory's `titlePath`. */
  title: string;
  /** Repo-relative. */
  file: string;
  line: number;
  status: string;
  error?: string;
  errorStack?: string;
  /** The failure's screenshot and page source, on the runner (absolute paths). */
  evidence?: Array<{ name: string; path: string; size: number }>;
  /** The page source the test failed on, redacted and capped. */
  pageSource?: string;
  pageSourceTruncated?: boolean;
  /** Dropped to keep the answer under `AGENT_RUN_TESTS_MAX_BYTES`. */
  errorStackOmitted?: true;
}

export interface AgentRunTestsResult {
  exitCode: number;
  durationMs: number;
  results: AgentTestResult[] | null;
  stderr: string;
  stdoutTail?: string;
}

/** As long as Playwright's `run_tests` may run. */
const AGENT_RUN_TIMEOUT_MS = 10 * 60 * 1000;
/**
 * Page source inlined per failed test, and for how many tests at most: a
 * tablet's whole element tree (iOS lists the tab bar last, so a phone's cut at
 * 20,000 already lost it). All the inlined copies together stay within
 * `AGENT_PAGE_SOURCE_BYTES` as JSON; `read_file` reads the rest at the
 * `evidence` path.
 */
export const AGENT_PAGE_SOURCE_CHARS = 100_000;
const AGENT_PAGE_SOURCE_TESTS = 3;
export const AGENT_PAGE_SOURCE_BYTES = 256 * 1024;
/**
 * The whole answer's ceiling as JSON, under the 512 KB Peeps accepts (as
 * `RUN_TESTS_RESULT_MAX_BYTES` is for Playwright's): past it, `fitAnswer`
 * drops the inlined page sources, then the error stacks, latest test first.
 */
export const AGENT_RUN_TESTS_MAX_BYTES = 400 * 1024;

/**
 * The agent's grep is a regular expression already (Peeps sends the same
 * `titleGrep` it sends Playwright, which matches mocha's full title too).
 * mocha builds its RegExp from a `.*` match of the string, which stops at a
 * line terminator, so those are spelled as escapes, as `mochaGrepFor` does.
 */
export function mochaGrepFromRegex(grep: string): string {
  return grep
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function runWdioCaptured(env: RunnerEnv, configPath: string, extraEnv: Record<string, string>): ReturnType<WdioRunner> {
  return new Promise((resolve) => {
    const child = spawn("npx", ["wdio", "run", configPath], {
      cwd: env.workingDirectory,
      env: { ...process.env, CI: "1", ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
      // Its own process group, so a timeout (or a signal: `stopAppiumRuns`) also stops the Appium service it started.
      detached: true,
    });
    trackProcessGroup(child);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout = (stdout + d.toString("utf8")).slice(-200_000)));
    child.stderr.on("data", (d: Buffer) => (stderr = (stderr + d.toString("utf8")).slice(-200_000)));
    const timer = setTimeout(() => {
      stderr += `\n[peeps] wdio did not finish in ${AGENT_RUN_TIMEOUT_MS / 1000}s and was stopped`;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, AGENT_RUN_TIMEOUT_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: `${stderr}\ncould not start WebdriverIO: ${error.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

/** Every test the local-results reporter recorded, with its last attempt's events. */
async function readLocalResults(resultsDir: string): Promise<LocalResultsLine[]> {
  let names: string[];
  try {
    names = (await readdir(resultsDir)).filter((name) => name.endsWith(".jsonl")).sort();
  } catch {
    return [];
  }
  const byRunId = new Map<string, LocalResultsLine>();
  for (const name of names) {
    for (const raw of (await readFile(path.join(resultsDir, name), "utf8")).split("\n")) {
      if (!raw.trim()) continue;
      let line: LocalResultsLine;
      try {
        line = JSON.parse(raw) as LocalResultsLine;
      } catch {
        continue;
      }
      const seen = byRunId.get(line.runId);
      if (seen) seen.events.push(...line.events);
      else byRunId.set(line.runId, { ...line, events: [...line.events] });
    }
  }
  return [...byRunId.values()];
}

/**
 * `run_tests` for an Appium suite: `npx wdio run` through the same wrapper
 * config `run` uses, narrowed to one spec file and, when given, the agent's
 * grep. The reporter records results locally (no Peeps runs exist for an
 * agent's run), and they come back in the Playwright `run_tests` shape, so a
 * heal or generate agent reads them unchanged: `title` is the title path
 * Peeps matches the target against, `status` is passed, failed or skipped.
 */
export async function runAppiumTests(
  env: RunnerEnv,
  input: {
    file: string;
    grep?: string;
    /** The session's Peeps environment (`environment.ts`), on top of the job's environment. */
    extraEnv?: Record<string, string>;
  },
  options: { redact?: (text: string) => string; runner?: WdioRunner } = {},
): Promise<AgentRunTestsResult> {
  const redact = options.redact ?? ((text: string) => text);
  const configPath = wdioConfigPath(env);
  const scratch = await mkdtemp(path.join(process.env.RUNNER_TEMP ?? tmpdir(), "peeps-agent-run-"));
  const planFile = path.join(scratch, "plan.json");
  const artifactsDir = path.join(scratch, "evidence");
  const resultsDir = path.join(scratch, "results");
  await mkdir(artifactsDir);
  const plan: AppiumPlanFile = { peepsUrl: env.peepsUrl, workspace: env.workspace, runs: [], resultsDir };
  await writeFile(planFile, JSON.stringify(plan), { mode: 0o600 });
  const wdioOptions: PeepsWdioOptions = {
    junitDir: null,
    // As a file URL: WebdriverIO globs a plain path, and `[id].spec.ts` is a glob.
    specs: [pathToFileURL(input.file).href],
  };
  if (input.grep) wdioOptions.grep = mochaGrepFromRegex(input.grep);

  const started = Date.now();
  let run = { code: 1, stdout: "", stderr: "" };
  let wrapper: Awaited<ReturnType<typeof writeWrapperConfig>> | undefined;
  try {
    wrapper = await writeWrapperConfig(configPath, wdioOptions);
    const extraEnv = { ...input.extraEnv, PEEPS_PLAN_FILE: planFile, PEEPS_ARTIFACTS_DIR: artifactsDir };
    run = await (options.runner ?? ((config, extra) => runWdioCaptured(env, config, extra)))(wrapper.configPath, extraEnv);
  } catch (error) {
    run = { ...run, stderr: `could not run WebdriverIO: ${String(error)}` };
  } finally {
    await wrapper?.cleanup().catch(() => undefined);
  }

  const sources = new Map<string, string | null>();
  const sourceOf = async (rel: string) => {
    if (!sources.has(rel)) sources.set(rel, await readFile(path.join(env.workspace, rel), "utf8").catch(() => null));
    return sources.get(rel) ?? null;
  };
  const results: AgentTestResult[] = [];
  let inlined = 0;
  let inlineBytes = 0;
  for (const line of await readLocalResults(resultsDir)) {
    const end = line.events.filter((event) => event.type === "test_end").at(-1);
    if (!end) continue;
    const titles = line.titlePath.split(TITLE_PATH_SEPARATOR);
    const source = await sourceOf(line.path);
    const result: AgentTestResult = {
      title: line.titlePath,
      file: line.path,
      line: source === null ? 1 : lineOf(source, titles),
      status: end.status ?? "unknown",
    };
    if (end.error) result.error = redact(end.error.slice(0, 2000));
    if (end.errorStack) result.errorStack = redact(end.errorStack.slice(0, 4000));
    if (end.attachments?.length) {
      result.evidence = end.attachments.map((a) => ({
        name: a.name,
        path: path.join(artifactsDir, "upload", path.basename(a.path)),
        size: a.size,
      }));
      const pageSource = result.evidence.find((e) => e.name.startsWith("page-source"));
      if (pageSource && inlined < AGENT_PAGE_SOURCE_TESTS && inlineBytes < AGENT_PAGE_SOURCE_BYTES) {
        const read = await readFile(pageSource.path, "utf8").catch(() => null);
        if (read !== null) {
          // Redacted whole before it is cut, so no secret is cut in half.
          const text = redact(read);
          const length = jsonFitLength(text, 0, AGENT_PAGE_SOURCE_CHARS, AGENT_PAGE_SOURCE_BYTES - inlineBytes);
          inlined += 1;
          result.pageSource = text.slice(0, length);
          inlineBytes += jsonBytes(result.pageSource);
          if (text.length > length) result.pageSourceTruncated = true;
        }
      }
    }
    results.push(result);
  }
  const outcome: AgentRunTestsResult = {
    exitCode: run.code,
    durationMs: Date.now() - started,
    results,
    stderr: redact(run.stderr.slice(-8000)),
  };
  if (run.code !== 0 || results.length === 0) outcome.stdoutTail = redact(run.stdout.slice(-4000));
  return fitAnswer(outcome);
}

/**
 * Many failures with long errors, beside the inlined page sources, can pass
 * what Peeps accepts, and then the agent gets no answer at all. Drop the page
 * sources from the latest results (`pageSourceTruncated` says `read_file` has
 * it), then their error stacks, until the answer fits or neither is left.
 */
export function fitAnswer(outcome: AgentRunTestsResult): AgentRunTestsResult {
  const results = outcome.results ?? [];
  let size = jsonBytes(outcome);
  for (let i = results.length - 1; i >= 0 && size > AGENT_RUN_TESTS_MAX_BYTES; i--) {
    if (results[i]!.pageSource === undefined) continue;
    const { pageSource: _dropped, ...rest } = results[i]!;
    results[i] = { ...rest, pageSourceTruncated: true };
    size = jsonBytes(outcome);
  }
  for (let i = results.length - 1; i >= 0 && size > AGENT_RUN_TESTS_MAX_BYTES; i--) {
    if (results[i]!.errorStack === undefined) continue;
    const { errorStack: _dropped, ...rest } = results[i]!;
    results[i] = { ...rest, errorStackOmitted: true };
    size = jsonBytes(outcome);
  }
  return outcome;
}
